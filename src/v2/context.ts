// The small context each layer reads: built fresh every turn from
// the files under AIDE_HOME. Nothing from earlier turns is carried except what the journal says.
import * as P from "../aide-paths.js";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { homedir } from "node:os";
import * as mem from "../aide-memory.js";
import * as sessions from "./sessions.js";
import { isOff } from "../claude-projects.js";

const read = (rel: string, d: any) => { try { return JSON.parse(readFileSync(join(mem.AIDE_HOME(), rel), "utf8")); } catch { return d; } };

/** One line per role: what it does and its usual job. It lives in the project's card, project.json "role_cards" (2026-12-08,
 *  D54: moved out of the code, so the memory map shows it under each role and the user can edit it there). None: "". */
export function roleCard(pack: string, role: string): string {
  const p = mem.findPack(pack) as any;
  return p?.role_cards?.[role] ?? "";
}

export function meCard(): string {
  const me = (() => { try { return JSON.parse(readFileSync(P.meFile(), "utf8")); } catch { return {}; } })() as any, p = (mem.pack("me") ?? {}) as any;
  const lines = [...(me.notes ?? []).map((n: string) => `- ${n}`), ...(p.memories ?? []).map((m: any) => `- ${String(m.text).slice(0, 200)}`),
    ...(me.tastes ?? []).map((t: any) => `- Taste: ${t.name} (${(t.aliases ?? []).join(", ")})`)];
  return "[Me] Memories about the user\n" + lines.join("\n");
}

/** 'me' for a role (2026-12-07, D47, docs/common-rules.md): the notes and memory lines only (no tastes like music), with their
 *  numbers, under a head that keeps them out of what a role writes about the applicant. "" when there is nothing. */
export const ROLE_ME_HEAD = "[Me] Memories about the user (for reference when speaking. Do not use them as facts in applications or writing)";
export function roleMeCard(): string {
  const me = (() => { try { return JSON.parse(readFileSync(P.meFile(), "utf8")); } catch { return {}; } })() as any, p = (mem.pack("me") ?? {}) as any;
  const lines = [...(me.notes ?? []).map((n: string) => `- ${n}`), ...(p.memories ?? []).map((m: any) => `- ${m.id ? `[${m.id}] ` : ""}${String(m.text).slice(0, 200)}`)];
  return lines.length ? `${ROLE_ME_HEAD}\n${lines.join("\n")}` : "";
}

export function packCatalog(): string {
  const out: string[] = [];
  for (const p of mem.packs() as any[]) {
    if (!p.roles?.length) continue;
    out.push(`- ${p.name}: ${p.summary ?? ""}`);
    for (const r of p.roles) out.push(`    · ${r}: ${roleCard(p.name, r)}`);
  }
  return "[Pack list] One per project, with roles inside\n" + out.join("\n");
}

type Line = { at: string; pack?: string; role?: string; text?: string; title?: string; url?: string; [k: string]: any };
export function journal(): Line[] {
  const f = P.journal();
  if (!existsSync(f)) return [];
  const out: Line[] = [];
  for (const l of readFileSync(f, "utf8").split("\n")) { try { out.push(JSON.parse(l)); } catch {} }
  // A line keeps the pack name it was written with (CCAIDE until 2026-12-03, Aide since): read it under the project's
  // current name, as Command Center shows it. The file itself is not rewritten.
  const names = new Map<string, string>();
  for (const r of out) if (r.pack) {
    if (!names.has(r.pack)) names.set(r.pack, (mem.findPack(r.pack) as any)?.name ?? r.pack);
    r.pack = names.get(r.pack);
  }
  return out;
}
const local = (iso: string) => new Date(iso);
const md = (d: Date) => `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
export const lineText = (r: Line) => r.text ?? [r.title, Array.isArray(r.did) ? `Done: ${r.did.join(", ")}` : r.did, r.not_done?.length ? `못 한 것: ${[].concat(r.not_done).join(", ")}` : "", r.notable].filter(Boolean).join(" · ");

/** A journal line cut to `width`. A line that says what is left ("못 한 것", what was not done) keeps that end: what is cut is the middle
 *  (2026-12-07, D41: one line must say what was done and what is left). */
export function cutLine(r: Line, width: number): string {
  const t = lineText(r);
  if (t.length <= width) return t;
  const at = t.lastIndexOf(" · 못 한 것: ");
  if (at < 0) return t.slice(0, width);
  const left = t.slice(at).slice(0, Math.floor(width / 2));
  return t.slice(0, width - left.length - 1) + "…" + left;
}

/** The ids of the user's requests a role did (its end line carries them, cc/request-journal.ts): those request lines are not
 *  listed again. */
function handled(rows: Line[]): Map<string, number> {
  const out = new Map<string, number>();
  rows.forEach((r, i) => { if (r.kind === "role-end") for (const id of r.requests ?? []) out.set(id, i); });
  return out;
}
const isRequestLine = (r: Line) => r.kind === "request";

/** The last n lines, with a header that says this is a partial view and how much there is. */
export function journalTail(n = 6, width = 220): string {
  const all = journal(), did = handled(all), rows = all.filter((r) => !(isRequestLine(r) && did.has(r.id)));
  if (!rows.length) return "[Journal] No lines have been written yet.";
  const today = md(local(rows[rows.length - 1].at));
  const todays = rows.filter((r) => md(local(r.at)) === today);
  const per = new Map<string, number>();
  for (const r of todays) per.set(r.pack || "no pack", (per.get(r.pack || "no pack") ?? 0) + 1);
  const lines = rows.slice(-n).map((r) => { const d = local(r.at), who = [r.pack, r.role].filter(Boolean).join(" · ");
    return `- ${md(d)} ${hm(d)}${who ? ` [${who}]` : ""} ${cutLine(r, width)}${r.url ? " · " + String(r.url).slice(0, 90) : ""}${r.session ? " · session: " + r.session : ""}${r.record ? " · role record: " + r.record : ""}`; });
  const head = `[Journal] Showing only the latest ${Math.min(n, rows.length)} lines. Lines written on the last day (${today}): ${todays.length} in all (${[...per].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}), total lines: ${rows.length}. Read the rest with recall.`;
  return head + "\n" + lines.join("\n");
}

/** The journal's last `days` calendar days, every line (2026-12-04: the main used to see 6 lines, about 600 characters; a week
 *  of activity lines is ~20–30k characters). Lines past `max` characters are left to recall, newest kept. */
export function journalDays(days = 7, width = 220, max = 40_000, now = new Date()): string {
  const rows = journal();
  if (!rows.length) return "[Journal] No lines have been written yet.";
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1)).getTime(); // midnight, local
  // a line keeps the site's name only: the full address and the conversation's path come with read_entry(#n) (measured
  // 2026-12-04: addresses and paths were a third of the characters and the costliest tokens)
  const host = (u: string) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return ""; } };
  const line = (r: Line, i: number) => { const d = local(r.at), who = [r.pack, r.role].filter(Boolean).join(" · ");
    return `- #${i} ${md(d)} ${hm(d)}${who ? ` [${who}]` : ""} ${cutLine(r, isRequestLine(r) ? Math.min(width, 100) : width)}${r.url ? " · " + host(r.url) : ""}${r.session ? " · has conversation" : ""}`; };
  const did = handled(rows);
  const recent = rows.map((r, i) => [r, i] as const).filter(([r]) => local(r.at).getTime() >= from && !(isRequestLine(r) && did.has(r.id)))
    .map(([r, i]) => ({ text: line(r, i), req: isRequestLine(r) }));
  // newest kept. The user's requests get at most 20% of the room, so a talkative day cannot push out what was done
  const kept: string[] = [];
  let size = 0, asked = 0;
  for (let k = recent.length - 1; k >= 0; k--) {
    const { text, req } = recent[k], need = text.length + 1;
    if (req && asked + need > max * 0.2) continue;
    if (size + need > max) break;
    size += need; if (req) asked += need;
    kept.push(text);
  }
  const shown = kept.reverse(), n = recent.length - shown.length;
  const head = `[Journal] Last ${days} days (from ${md(new Date(from))}), lines: ${recent.length}${n ? `, showing the latest ${shown.length} (the earlier ${n} left out because of length)` : ", all shown"}. Total lines: ${rows.length}; read older ones with recall.`;
  return shown.length ? head + "\n" + shown.join("\n") : `${head}\n(no lines were written in this period)`;
}

/** recall: plain word + day search over the journal, short lines with ids. Lines with more of the words come first (D41);
 *  talk: only lines that have their conversation (the ones left when a session closed). */
export function recall(query = "", day = "", now = new Date(), talk = false): string {
  const words = String(query).toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const want = day === "오늘" ? md(now) : day === "어제" ? md(new Date(now.getTime() - 86400000)) : String(day || "").trim().replace(/^(\d)\//, "0$1/").replace(/\/(\d)$/, "/0$1");
  const rows = journal(), out: { score: number; i: number; line: string; end: number }[] = [];
  const did = handled(rows);
  rows.forEach((r, i) => {
    const d = local(r.at);
    if (want && md(d) !== want) return;
    if (talk && (!r.session || isRequestLine(r))) return;
    const t = lineText(r);
    const hay = (t + " " + (r.said ?? "") + " " + (r.url ?? "") + " " + r.at).toLowerCase();
    const score = words.filter((w) => hay.includes(w)).length;
    if (words.length && !score) return;
    out.push({ score, i, end: isRequestLine(r) ? did.get(r.id) ?? -1 : -1, line: `- #${i} ${md(d)} ${hm(d)} [${r.pack ?? ""}${r.role ? "·" + r.role : ""}] ${cutLine(r, 160)}${t.length > 160 ? "… (cut)" : ""}${r.session ? " · session: " + r.session : ""}${r.record ? " · role record: " + r.record : ""}` });
  });
  // a request a role did is left to that role's line, when that line is found too (else its words stay findable)
  const found = new Set(out.map((x) => x.i));
  for (let k = out.length - 1; k >= 0; k--) if (found.has(out[k].end)) out.splice(k, 1);
  const open = talk ? "" : openWords(words, want, rows);
  if (!out.length) return open || "(not in the journal)";
  // more words first; among equals the newest are the ones kept, and they are listed in order of time
  const shown = out.sort((a, b) => b.score - a.score || b.i - a.i).slice(0, 40).sort((a, b) => b.score - a.score || a.i - b.i);
  const how = words.length > 1 ? "lines matching the most words first" : "";
  const dropped = out.length > 40 ? `, showing only 40 lines, ${words.length > 1 ? "those matching the most words and most recent" : "the most recent"} (${out.length - 40} left out)` : "";
  return `Lines found: ${out.length}${dropped}${how ? ` · ${how}` : ""}\n` + shown.map((x) => x.line).join("\n") + (open ? "\n" + open : "");
}
/** Work folders not closed yet (or never closed: Aide ended first): only the flow record is there, no conversation copy. */
const openFolders = () => !existsSync(sessions.KEPT()) ? [] : readdirSync(sessions.KEPT()).map((d) => join(sessions.KEPT(), d))
  .filter((d) => existsSync(join(d, "flow.jsonl")) && !existsSync(join(d, "main.jsonl")));

/** What the user said in those folders that holds the words: their closing has not written any line yet, so recall reads the
 *  flow record itself. Words already on a journal line (a request line) are not shown twice. */
function openWords(words: string[], want: string, rows: Line[], keep = 8): string {
  if (!words.length) return "";
  const seen = new Set(rows.filter(isRequestLine).map((r) => String(r.said)));
  const hits: { score: number; at: string; text: string; dir: string }[] = [];
  for (const dir of openFolders()) {
    for (const l of readFileSync(join(dir, "flow.jsonl"), "utf8").split("\n")) {
      if (!l.includes('"type":"heard"')) continue; // most of the file is tool results: not parsed
      let e: any; try { e = JSON.parse(l); } catch { continue; }
      const text = String(e.text ?? "").replace(/\s+/g, " ").trim();
      if (e.type !== "heard" || !text || text.startsWith("[") || seen.has(text) || (want && md(local(e.at)) !== want)) continue;
      const low = text.toLowerCase(), score = words.filter((w) => low.includes(w)).length;
      if (score) hits.push({ score, at: e.at, text, dir });
    }
  }
  if (!hits.length) return "";
  const shown = hits.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at)).slice(0, keep);
  return `--- Places where the user said this in work not yet closed: ${hits.length}${hits.length > keep ? ` (only ${keep} shown)` : ""} · for the surrounding text, pass that session path to read_session ---\n`
    + shown.map((h) => `- ${md(local(h.at))} ${hm(local(h.at))} ${around(h.text, words, 240)} · session: ${h.dir}`).join("\n");
}

export function readEntry(id: string): string {
  const r = journal()[Number(String(id).replace("#", ""))];
  return r ? JSON.stringify(r) : "(there is no line with that number)";
}

/** One session file as turns of talk, whole: what the user said, what Aide and its roles said, what tools were called and
 *  answered. `max` is how much of one is shown when the conversation is read from its end. */
type Said = { who: string; text: string; max?: number };
function said(f: string): Said[] {
  const out: Said[] = [];
  const flow = basename(f) === "flow.jsonl";
  for (const l of readFileSync(f, "utf8").split("\n")) {
    // the flow record of work not closed yet (cc/flow.ts): what was said and handed over, with its time. Tool lines are skipped
    if (flow && !/"type":"(heard|say|role)"/.test(l)) continue;
    let e: any; try { e = JSON.parse(l); } catch { continue; }
    if (flow) {
      const when = e.at ? `${md(local(e.at))} ${hm(local(e.at))} ` : "";
      if (e.type === "heard") out.push({ who: `${when}User turn: `, text: String(e.text ?? "") });
      else if (e.type === "say") out.push({ who: `${when}Aide: `, text: String(e.text ?? ""), max: 600 });
      else if (e.type === "role") out.push({ who: `${when}  Delegated to ${e.role ?? ""}: `, text: String(e.title ?? e.text ?? ""), max: 300 });
      continue;
    }
    const c = e.message?.content;
    if (e.type === "user") {
      if (typeof c === "string") { out.push({ who: "User turn: ", text: c }); continue; }
      for (const b of c ?? []) {
        if (b.type === "text" && !/^\[(나|새 세션)\]/.test(String(b.text)) && b.text !== sessions.PHOTO) out.push({ who: "User turn: ", text: String(b.text) });
        if (b.type === "tool_result") { const t = typeof b.content === "string" ? b.content : (b.content ?? []).filter((x: any) => x.type === "text").map((x: any) => x.text).join(" "); out.push({ who: "  Tool result: ", text: t, max: 800 }); }
      }
    } else if (e.type === "assistant") {
      for (const b of c ?? []) {
        if (b.type === "text" && b.text.trim()) out.push({ who: "Aide: ", text: b.text });
        if (b.type === "tool_use") out.push({ who: `  Tool called by Aide: ${String(b.name).split("__").pop()} `, text: JSON.stringify(b.input), max: 300 });
      }
    }
  }
  return out;
}
const words = (f: string) => said(f).map((x) => x.who + (x.max ? x.text.slice(0, x.max) : x.text)).join("\n");
const tail = (t: string, max: number) => (t.length > max ? `(first ${t.length - max} characters omitted)\n` + t.slice(-max) : t);
const one = (t: string, n: number) => { const s = t.replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };

/** the part of one turn around what was looked for */
function around(t: string, find: string[], size: number): string {
  if (t.length <= size) return t;
  const low = t.toLowerCase(), hits = find.map((w) => low.indexOf(w)).filter((i) => i >= 0);
  const from = Math.max(0, (hits.length ? Math.min(...hits) : 0) - Math.floor(size / 3));
  return (from ? "…" : "") + t.slice(from, from + size) + (from + size < t.length ? "…" : "");
}

/** The places in these conversations where the words are: each with the turn before and after, in order. Turns holding every
 *  word come first; when none does, those holding the most. More than fits: the latest ones, and how many were left. */
function search(files: string[], query: string, max: number): string {
  const find = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
  const read = files.map((file) => ({ file, turns: said(file) }));
  const score = (x: Said) => { const t = (x.who + x.text).toLowerCase(); return find.filter((w) => t.includes(w)).length; };
  const best = Math.max(0, ...read.flatMap((r) => r.turns.map(score)));
  if (!best) return `("${query}" is not in this conversation. Search again with fewer or different words. Searched: ${files.length} files)`;
  // every turn to show, in order: the hits and the turn on each side
  const parts: { file: string; i: number; hit: boolean; text: string }[] = [];
  for (const { file, turns } of read) {
    const hit = new Set(turns.map((x, i) => (score(x) === best ? i : -1)).filter((i) => i >= 0));
    for (let i = 0; i < turns.length; i++) {
      const x = turns[i];
      if (hit.has(i)) parts.push({ file, i, hit: true, text: x.who + around(x.text, find, 900) });
      else if (hit.has(i - 1) || hit.has(i + 1)) parts.push({ file, i, hit: false, text: x.who + one(x.text, 200) });
    }
  }
  let from = parts.length, size = 0;
  while (from > 0 && (from === parts.length || size + parts[from - 1].text.length <= max)) size += parts[--from].text.length;
  const shown = parts.slice(from), total = parts.filter((p) => p.hit).length, kept = shown.filter((p) => p.hit).length;
  const head = `"${query}" found in ${total} places${kept < total ? `, showing only the last ${kept} (add words to narrow it down)` : ""}${best < find.length ? ` · no place has all the words, so these are places with ${best} of them` : ""}`;
  return head + "\n" + shown.map((p, k) => {
    const last = shown[k - 1];
    return (last?.file !== p.file ? `\n--- ${p.file} ---\n` : p.i > last.i + 1 ? "…\n" : "") + p.text;
  }).join("\n");
}

/** one line of the role list: where it is, how long, what it was asked and how it ended */
function roleLine(file: string): string {
  const turns = said(file), len = words(file).length;
  const asked = turns.find((x) => x.who.includes("사용자 차례"))?.text ?? "", end = [...turns].reverse().find((x) => x.who === "Aide: ")?.text ?? "";
  return `- ${file} · ${len} chars${asked ? `\n  Instruction received: ${one(asked, 160)}` : ""}${end ? `\n  Last words: ${one(end, 200)}` : ""}`;
}

/** read_session: the conversation of a piece of work. path = the journal's '세션:' (session:) path: a kept work folder (main + its
 *  roles), one file in it, or the file of a session that is still open. With `query`, the places where those words are (in
 *  a folder: the main's and every role's). Without it, the end of the conversation; a folder also lists its roles'
 *  conversations, to be read one by one. */
export function readSession(path: string, query = "", max = 12000): string {
  let f = resolve(String(path).replace(/^~(?=\/)/, homedir()));
  // a line written while its session was open names that session's own file; once the session closed and was tidied the file is
  // gone and the conversation is in the kept folder (…/<MM-DD>-<id8>): found by the id in the file's name
  const gone = /\/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/.exec(f);
  if (gone && !existsSync(f) && f.startsWith(sessions.CLAUDE() + "/") && existsSync(sessions.KEPT())) {
    const k = readdirSync(sessions.KEPT()).find((d) => d.endsWith("-" + gone[1]));
    if (k) f = join(sessions.KEPT(), k);
  }
  if (![sessions.CLAUDE(), sessions.KEPT()].some((r) => f.startsWith(r + "/")) || !existsSync(f)) return "(There is no session at that path. Pass the '세션:' (session) path from the journal exactly as written.)";
  // a project the user switched off on the welcome page is never read (first-version spec 8.6, src/claude-projects.ts)
  if (isOff(f)) return "(That project is switched off in Command Center, so Aide does not read it.)";
  const q = String(query ?? "").trim();
  if (!statSync(f).isDirectory()) {
    if (!f.endsWith(".jsonl")) return "(Not a session file)";
    return (q ? search([f], q, max) : tail(words(f), max)) || "(empty session)";
  }
  // a work not closed yet has no copy: its flow record stands for the main's conversation, and its roles are the open
  // session's own subagent files
  const kept = join(f, "main.jsonl"), main = existsSync(kept) ? kept : join(f, "flow.jsonl");
  const rolesIn = existsSync(kept) ? join(f, "roles") : openSubagents(f);
  const roles = rolesIn && existsSync(rolesIn) ? readdirSync(rolesIn).filter((x) => x.endsWith(".jsonl"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((r) => join(rolesIn, r)) : [];
  const files = [...(existsSync(main) ? [main] : []), ...roles];
  if (q) return files.length ? search(files, q, max) : "(empty session)";
  const out = [(existsSync(main) && tail(words(main), max)) || "(empty session)"];
  if (roles.length) out.push(`\n--- ${roles.length} conversations held by roles in this work (contents not attached. read_session only the ones you need by their path, or use query to search by word) ---\n${roles.map(roleLine).join("\n")}`);
  return out.join("\n");
}

/** <MM-DD>-<id8> → the subagent folder of the session still open under Claude Code, or "". */
function openSubagents(dir: string): string {
  const id8 = /-([0-9a-f]{8})$/.exec(dir)?.[1];
  if (!id8) return "";
  try {
    for (const d of readdirSync(sessions.CLAUDE())) {
      const hit = readdirSync(join(sessions.CLAUDE(), d)).find((x) => x.startsWith(id8 + "-") && x.endsWith(".jsonl"));
      if (hit) return join(sessions.CLAUDE(), d, hit.replace(/\.jsonl$/, ""), "subagents");
    }
  } catch {}
  return "";
}

/** Pack card for a worker: summary, shared memories, this role's memories. */
/** hide: lines to leave out of the card (for a role that receives the original guidelines, the lines moved over from that original are left out, so it gets only the original, section 15) */
export function packCard(pack: string, role: string, hide?: (m: any) => boolean): string {
  const p = mem.findPack(pack) as any;
  if (!p) return `[Pack card] ${pack}: (no such pack)`;
  const line = (m: any) => `- ${m.id ? `[${m.id}] ` : ""}${m.text}`; // line numbers (D39)
  const ms = (p.memories ?? []).filter((m: any) => !hide?.(m));
  const shared = ms.filter((m: any) => !m.role).map(line);
  const mine = ms.filter((m: any) => (m.role ?? "").toLowerCase() === role.toLowerCase()).map(line);
  return `[Pack card] ${p.name}: ${p.summary ?? ""}\n[Shared pack memory] used by every role in this pack\n${shared.join("\n") || "- (none)"}\n[Role memory] used only by ${role}\n${mine.join("\n") || "- (none)"}`;
}

/** The applicant's profile text plus the file paths it names (applicant.py's memory leaves `files` out). */
export function applicantFacts(memoryText: string): string {
  const files = P.profileFiles();
  const keep = Object.entries(files).filter(([k]) => ["resume_pdf", "resume_pdf_fr", "resume_json", "appeal_index"].includes(k));
  return memoryText + "\n[File paths] open only when needed\n" + keep.map(([k, v]) => `${k}: ${v}`).join("\n");
}
