// Memory that code puts straight in is shown as a tool line (D44, 2026-12-07, reason: memory that was brought in is visible on screen). Each receiver (main, role) gets one "기억 들고 옴: …" ("brought memory: …") line; expanding it shows what went in.
//   - What is counted is the text actually put in: the main's [새 세션] ("new session") text, the role card file used when the session was opened, the attached
//     instructions Claude Code wrote into the session file (attachment "instructions"), and the tool result holding the applicant profile. What was left out because of length is noted as left out.
//   - The existing tool line (tool, tool_out) is used as is: it stays in the box, the Command Center's Now tab, and the flow record (cc/flow.ts). It is not spoken.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emit } from "../events.js";
import * as mem from "../aide-memory.js";
import { APPEAL_HEAD, QA_HEAD } from "./writing-material.js";
import { L } from "../lang.mjs";

export const TOOL = "memory_loaded";
/** short: its piece of the one line. line: one line when the row is opened. full: what went in, for Command Center. */
export type Part = { short: string; line: string; full?: string[]; cut?: boolean };

const bullets = (t: string) => t.split("\n").filter((l) => l.startsWith("- ") && !l.startsWith("- (없음)"));
const begin = (s: string, n = 80) => (s.length > n ? s.slice(0, n) + "…" : s);

/** "me-1, me-2, me-3, me-7" → "me-1~3, me-7" */
export function ranges(ids: string[]): string {
  const out: { head: string; from: number; to: number }[] = [];
  for (const id of ids) {
    const m = /^(.*)-(\d+)$/.exec(id);
    const head = m ? m[1] : id, n = m ? Number(m[2]) : NaN, last = out.at(-1);
    if (last && last.head === head && n === last.to + 1) last.to = n;
    else out.push({ head, from: n, to: n });
  }
  return out.map((r) => (Number.isNaN(r.from) ? r.head : r.from === r.to ? `${r.head}-${r.from}` : `${r.head}-${r.from}~${r.to}`)).join(", ");
}

/** The lines under a "[header]" line, up to the next header or a blank line. null: the header is not there. */
function section(text: string, header: string): string | null {
  const lines = text.split("\n"), at = lines.findIndex((l) => l.startsWith(header));
  if (at < 0) return null;
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) { if (!l.trim() || l.startsWith("[")) break; out.push(l); }
  return out.join("\n");
}

/** What code puts at the head of a new main session: [나] ("me"), the project list, the journal (v2/context.ts). */
export function mainParts(text: string): Part[] {
  const parts: Part[] = [];
  const between = (from: string, to: string) => { const a = text.indexOf(from); if (a < 0) return ""; const b = to ? text.indexOf(to, a + from.length) : -1; return text.slice(a, b < 0 ? undefined : b); };
  const me = between("[나] ", "\n\n[팩 목록]");
  if (me) {
    // the card carries no numbers: each injected line is found back among the drawer's lines (D39)
    const mine = ((mem.pack("me") as any)?.memories ?? []) as { id?: string; text?: string }[];
    const ids: string[] = [], full: string[] = [];
    let plain = 0, long = 0;
    for (const l of bullets(me)) {
      const m = mine.find((x) => `- ${String(x.text).slice(0, 200)}` === l.trimEnd() || `- ${String(x.text).slice(0, 200)}`.split("\n")[0] === l);
      if (m?.id) ids.push(m.id); else plain++;
      if (m && String(m.text).length > 200) long++;
      full.push(`${m?.id ? `[${m.id}] ` : ""}${begin(l.slice(2))}`);
    }
    parts.push({ short: L(`나 ${full.length}`, `me ${full.length}`), full, cut: long > 0,
      line: L(`나 ${full.length}줄${ids.length ? `: ${ranges(ids)}` : ""}${plain ? `${ids.length ? ", " : ": "}번호 없는 줄 ${plain}` : ""}${long ? ` · ${long}줄은 200자까지만` : ""}`,
        `About you: ${full.length} lines${ids.length ? `: ${ranges(ids)}` : ""}${plain ? `${ids.length ? ", " : ": "}${plain} without a number` : ""}${long ? ` · ${long} cut at 200 characters` : ""}`) });
  }
  const list = between("[팩 목록]", "\n\n[일지]");
  if (list) {
    const names = list.split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).split(":")[0]);
    parts.push({ short: L(`프로젝트 ${names.length}`, `projects ${names.length}`), line: L(`프로젝트 목록 ${names.length}개: ${names.join(", ")}`, `Project list (${names.length}): ${names.join(", ")}`), full: list.split("\n").slice(1).map((l) => begin(l)) });
  }
  const journal = between("[일지]", "");
  if (journal) {
    const rows = journal.split("\n").filter((l) => /^- #\d+ /.test(l)), no = (l: string) => /^- (#\d+)/.exec(l)![1];
    const left = Number(/앞 (\d+)줄은 길이 때문에 뺌/.exec(journal)?.[1] ?? 0), days = /최근 (\d+)일/.exec(journal)?.[1];
    parts.push({ short: L(`일지 ${rows.length}줄`, `journal ${rows.length}`), cut: left > 0, full: [journal.split("\n")[0].replace(/^\[일지\] /, "")],
      line: L(`일지${days ? ` 최근 ${days}일` : ""} ${rows.length}줄${rows.length ? ` (${no(rows[0])}~${no(rows.at(-1)!)})` : ""}${left ? ` · 앞 ${left}줄은 길이 때문에 빠짐` : ""}`,
        `Journal${days ? `, last ${days} days` : ""}: ${rows.length} lines${rows.length ? ` (${no(rows[0])}~${no(rows.at(-1)!)})` : ""}${left ? ` · ${left} earlier lines left out for length` : ""}`) });
  }
  return parts;
}

/** One Claude Code memory index as it went in, against its file: how many lines, and how many did not fit. */
function indexPart(file: string, got: string, who: string, kind: string): Part {
  const whole = (() => { try { return readFileSync(file, "utf8").trim(); } catch { return ""; } })();
  const lines = bullets(got), all = bullets(whole).length;
  const cut = !!whole && got.trim().length < whole.length && whole.startsWith(got.trim().slice(0, 200));
  return { short: L(`${kind} 목차 ${cut ? `${lines.length}/${all}` : lines.length}줄`, `${kind} index ${cut ? `${lines.length}/${all}` : lines.length}`), cut,
    line: L(`Claude Code 목차(${who}) ${cut ? `${all}줄 중 앞 ${lines.length}줄만 · ${got.trim().length.toLocaleString("en-US")}자에서 잘림` : `${lines.length}줄`}`,
      `Claude Code index (${who}): ${cut ? `first ${lines.length} of ${all} lines · cut at ${got.trim().length.toLocaleString("en-US")} characters` : `${lines.length} lines`}`),
    full: lines.map((l) => begin(/^- \[([^\]]+)\]/.exec(l)?.[1] ?? l.slice(2), 60)) };
}
/** "…/.claude/projects/-Users-x-work-command-center/memory/MEMORY.md" → "command-center" */
const projectOf = (file: string) => dirname(dirname(file)).split("/").pop()!.replace(/^.*-work-/, "").replace(/^-Users-[^-]+-/, "") || L("저장소", "repo");

/** A role card (the agent file as written when the session opened): project memory, this role's memory, the repos' indexes. */
export function cardParts(card: string): Part[] {
  const parts: Part[] = [];
  for (const [header, name, short] of [["[나] ", L("나", "About you"), L("나", "me")], ["[팩 공통 기억]", L("프로젝트 공통", "Project memory"), L("공통", "project")], ["[역할 기억]", L("역할", "Role memory"), L("역할", "role")]] as const) {
    const s = section(card, header);
    if (s == null) continue;
    const lines = bullets(s), ids = lines.map((l) => /^- \[([\w-]+-\d+)\]/.exec(l)?.[1]).filter((x): x is string => !!x), plain = lines.length - ids.length;
    parts.push({ short: `${short} ${lines.length}`, full: lines.map((l) => begin(l.slice(2))),
      line: L(`${name} ${lines.length}줄${ids.length ? `: ${ranges(ids)}` : ""}${plain && ids.length ? `, 번호 없는 줄 ${plain}` : ""}`, `${name}: ${lines.length} lines${ids.length ? `: ${ranges(ids)}` : ""}${plain && ids.length ? `, ${plain} without a number` : ""}`) });
  }
  // the repos' CLAUDE.md · AGENTS.md as they are, for a role that edits code (instr-sources.ts rawBlock, section 15)
  const ia = card.indexOf("[이 저장소의 Claude Code 지침]");
  if (ia >= 0) {
    const end = card.indexOf("[이 프로젝트의 Claude Code 기억]", ia), block = card.slice(ia, end < 0 ? undefined : end);
    const files = [...block.matchAll(/^(\/\S*\/((?:\.claude\/)?[\w.]+\.md))( \(앞 [\d,]+자\))?$/gm)];
    const name = (f: RegExpMatchArray) => `${f[2]}(${f[1].slice(0, -f[2].length - 1).split("/").pop()})`;
    if (files.length) parts.push({ short: L(`지침 ${files.length}`, `guides ${files.length}`), cut: files.some((f) => !!f[3]), full: files.map((f) => f[1]),
      line: L(`Claude Code 지침 원본 ${files.length}개: ${files.map(name).join(", ")}${files.some((f) => f[3]) ? " · 일부는 앞부분만" : ""}`, `Claude Code guide files (${files.length}): ${files.map(name).join(", ")}${files.some((f) => f[3]) ? " · some only in part" : ""}`) });
  }
  const at = card.indexOf("[이 프로젝트의 Claude Code 기억]");
  if (at >= 0) {
    const block = card.slice(at), heads = [...block.matchAll(/^(\/[^\n]*) \((\/[^\n]*\/memory)\)$/gm)];
    heads.forEach((h, i) => parts.push(indexPart(join(h[2], "MEMORY.md"), block.slice(h.index! + h[0].length, heads[i + 1]?.index), `${h[1].split("/").pop()}, ${L("역할 카드", "role card")}`, L("저장소", "repo"))));
  }
  return parts;
}

/** The agent files of the roles, read as the session opens: what each role will be started with. */
export function cards(root: string, roles: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of roles) {
    const [pack, role] = key.split(":");
    try { out[key] = readFileSync(join(root, pack, "agents", `${role}.md`), "utf8"); } catch {}
  }
  return out;
}

/** What Claude Code itself attached to this session (its own record of it). null: not written yet. */
export function attached(sessionFile: string): Part[] | null {
  if (!sessionFile || !existsSync(sessionFile)) return null;
  let files: any[] | null = null;
  for (const l of readFileSync(sessionFile, "utf8").split("\n")) {
    if (!l.includes('"instructions"')) continue;
    try { const a = JSON.parse(l).attachment; if (a?.type === "instructions" && Array.isArray(a.files)) files = a.files; } catch {}
  }
  if (!files) return null;
  return files.map((f) => {
    const path = String(f.path ?? ""), got = String(f.content ?? "");
    if (path.endsWith("/MEMORY.md")) return indexPart(path, got, `${projectOf(path)}, ${L("자동", "automatic")}`, L("자동", "auto"));
    const name = path.split("/").pop() || L("지침", "guide");
    return { short: name, line: L(`${name} ${got.split("\n").length}줄`, `${name}: ${got.split("\n").length} lines`) };
  });
}

/** The applicant's profile inside a text code handed over: the numbered facts (ats_map) or the judging slice. */
export function profileParts(text: string): Part[] {
  const parts: Part[] = [];
  // numbered facts only where ats_map puts them: a line of the posting that starts "R1 " is not one
  const facts = text.includes("APPLICANT FACTS") ? text.slice(text.lastIndexOf("APPLICANT FACTS")) : "";
  const numbered = (letter: string) => [...facts.matchAll(new RegExp(`^(${letter}\\d+) `, "gm"))].map((m) => m[1]);
  const p = numbered("P"), r = numbered("R");
  const span = (a: string[]) => (a.length > 1 ? `${a[0]}~${a.at(-1)}` : a[0]);
  if (p.length) parts.push({ short: L(`프로필 ${p.length}`, `profile ${p.length}`), line: L(`지원자 프로필 ${p.length}항목 (${span(p)})`, `Applicant profile: ${p.length} items (${span(p)})`) });
  else {
    const slice = /\[프로필 중 판단에 쓰는 부분\]\n(\{[\s\S]*?\n\})/.exec(text)?.[1];
    let keys: string[] = [];
    try { keys = slice ? Object.keys(JSON.parse(slice)) : []; } catch {}
    if (keys.length) parts.push({ short: L(`프로필 ${keys.length}칸`, `profile ${keys.length}`), line: L(`지원자 프로필 중 판단에 쓰는 ${keys.length}칸: ${keys.join(", ")}`, `Applicant profile, ${keys.length} fields used for judging: ${keys.join(", ")}`), full: String(slice).split("\n").slice(0, 80).map((l) => begin(l)) });
  }
  const resume = r.length ? r.length : (section(text, "[이력서]") ?? "").split("\n").filter((l) => l.trim() && !l.startsWith("(이력서를")).length;
  if (parts.length && resume) parts.push({ short: L(`이력서 ${resume}`, `resume ${resume}`), line: L(`이력서 ${resume}조각${r.length ? ` (${span(r)})` : ""}`, `Resume: ${resume} pieces${r.length ? ` (${span(r)})` : ""}`) });
  const criteria = bullets(section(text, "[판단 기준") ?? "");
  if (criteria.length) parts.push({ short: L(`기준 ${criteria.length}`, `criteria ${criteria.length}`), line: L(`판단 기준 ${criteria.length}줄`, `Judging criteria: ${criteria.length} lines`), full: criteria.map((l) => begin(l.slice(2))) });
  parts.push(...writingParts(text));
  return parts;
}

/** The writing guide and the confirmed answers code put in for written answers (D51, cc/writing-material.ts): ats_map's
 *  answer, or the hand's `fields` output that first showed a written-answer field. */
export function writingParts(text: string): Part[] {
  const parts: Part[] = [];
  const g = text.indexOf(`${APPEAL_HEAD} (the appeal index`);
  if (g >= 0) parts.push({ short: L("글쓰기 안내", "writing guide"), line: L("글쓰기 안내 (어필 색인 전체, 근거로는 안 씀)", "Writing guide (the whole appeal index, not used as evidence)") });
  const q = text.indexOf(`${QA_HEAD} (`);
  if (q >= 0) {
    const qs = [...text.slice(q).matchAll(/^- Q: (.*)$/gm)].map((m) => begin(m[1]));
    parts.push({ short: L(`확인한 답 ${qs.length}`, `confirmed answers ${qs.length}`), line: L(`사용자가 확인한 답 ${qs.length}개 (특정 회사용 제외, 각도·말투 참고)`, `Answers you confirmed: ${qs.length} (not company-specific; for angle and tone)`), full: qs });
  }
  return parts;
}

/** The row's one line, the lines it opens to, and the whole of it for Command Center. */
export function rowOf(parts: Part[]) {
  const title = `${L("기억 들고 옴", "Brought memory")}${parts.some((p) => p.cut) ? L("(일부 잘림)", " (partly cut)") : ""}: ${parts.map((p) => p.short).join(" · ")}`; // the mark first: a long line is cut on screen
  const lines = parts.map((p) => p.line);
  const out = parts.map((p) => [p.line, ...(p.full ?? []).map((l) => `  - ${l}`)].join("\n")).join("\n\n");
  return { title, lines, out };
}

let seq = 0;
/** One row for whoever received it: the main (no task) or a role's box. Nothing is said. */
export function show(parts: Part[], to: { role?: string; task?: string } = {}) {
  if (!parts.length) return;
  const { title, lines, out } = rowOf(parts), id = `memory-${Date.now()}-${seq++}`;
  emit({ type: "tool", tool: TOOL, args: {}, text: `${to.role ? `${to.role}: ` : ""}${title}`, role: to.role, task: to.task, label: title, icon: "sf:brain", details: lines, done: true, id } as any);
  emit({ type: "tool_out", id, text: out.length > 12_000 ? out.slice(0, 12_000) : out, full: out.length } as any);
}

/** Claude Code writes what it attached a moment after the session or role starts: look until it is there, then show one row.
 *  Never found: the row still comes, with what code put in, and says the index could not be checked. */
export function showWhenAttached(own: Part[], sessionFile: () => string, done: (parts: Part[]) => void, tries = 40, gap = 250) {
  const look = (left: number) => {
    let got: Part[] | null = null;
    try { got = attached(sessionFile()); } catch {}
    if (got) return done([...own, ...got]);
    if (left > 0) { setTimeout(() => look(left - 1), gap).unref?.(); return; }
    done([...own, { short: L("자동 목차 확인 못 함", "auto index not checked"),
      line: L("Claude Code가 붙인 자동 목차는 확인하지 못함", "Could not check the memory index Claude Code adds by itself") }]);
  };
  look(tries);
}
