// Claude Code 지침 옮겨 오기 (2026-12-09, docs/spec/15-instr-import.md).
//   에이드는 CLAUDE.md·AGENTS.md를 통째로 읽지 않는다(--setting-sources ""). 대신
//   1. 켤 때와 메인 세션을 열 때 지침 파일의 문단 지문을 지난번 것과 견주고 (me/instr-sources.json),
//   2. 바뀐 문단이 있을 때만 기억의 문의 옮겨 오기 갈래(Opus)에 묻고 (memory-gate.ts fromInstructions),
//   3. 더하기·고치기·지우기 제안을 me/instr-proposals.json에 쌓는다. 받기·버리기는 커맨드 센터(cc/instr.py)에서 사용자가 한다.
//   코드를 고치는 역할은 따로 저장소 지침 원본을 받는다 (rawBlock, cc/packs.ts).
//   사용자 Claude Code 설정(settings.json)은 보지 않는다.
import { L } from "./lang.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as P from "./aide-paths.js";
import * as mem from "./aide-memory.js";
import * as PF from "./cc/packfolder.js";
import { fromInstructions, type InstrItem, type InstrUnit } from "./memory-gate.js";

/** 저장소 위에서 Claude Code가 읽는 지침 글 파일 (settings.json은 넣지 않는다) */
export const NAMES = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];
const MAX_CHARS = 40_000; // 한 파일에서 보는 글의 끝
export const RAW_CAP = 6_000; // 역할 카드에 싣는 원본 한 파일의 앞부분 (자동 메모리 목차와 같은 크기)

export const userFile = () => join(homedir(), ".claude", "CLAUDE.md");

export type Source = { file: string; dest: "me" | { id: string; name: string }[] };
export type Proposal = {
  id: string; at: string; status: "open" | "taken" | "dropped" | "gone" | "kept";
  kind: InstrItem["kind"]; file: string; h: string; pack: string; packName: string;
  line: string; before?: string; target?: string; why: string; unitText?: string; decidedAt?: string;
};
type State = { files: Record<string, { units: InstrUnit[]; at: string }> };

const read = <T>(f: string, fallback: T): T => { try { return JSON.parse(readFileSync(f, "utf8")) as T; } catch { return fallback; } };
function write(f: string, data: unknown) {
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1));
  renameSync(tmp, f);
}
const readText = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
const hash = (t: string) => createHash("sha1").update(t.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 12);

/** 문단 나누기: 빈 줄, 목록 한 칸마다 한 문단. 제목은 문단이 아니라 뒤 문단의 머리. 코드 울타리 안은 나누지 않는다. */
export function units(text: string): InstrUnit[] {
  const out: InstrUnit[] = [], seen = new Set<string>();
  let head = "", cur: string[] = [], fence = false;
  const flush = () => {
    const t = cur.join("\n").trim(); cur = [];
    if (!t) return;
    const h = hash(t);
    if (!seen.has(h)) { seen.add(h); out.push({ h, text: t, ...(head ? { head } : {}) }); }
  };
  for (const line of text.slice(0, MAX_CHARS).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { if (!fence) flush(); fence = !fence; cur.push(line); if (!fence) flush(); continue; }
    if (fence) { cur.push(line); continue; }
    if (!line.trim()) { flush(); continue; }
    if (/^#{1,6}\s/.test(line)) { flush(); head = line.replace(/^#+\s*/, "").trim(); continue; }
    if (/^\s{0,3}([-*+]|\d+[.)])\s/.test(line)) flush();
    cur.push(line);
  }
  flush();
  return out;
}

/** 보는 파일과 갈 곳: 전역 CLAUDE.md → 나, 프로젝트 저장소의 지침 → 그 저장소를 쓰는 프로젝트들 */
export function sources(): Source[] {
  const byFile = new Map<string, { id: string; name: string }[]>();
  for (const p of mem.packs() as any[]) {
    if (p.id === "me" || p.made_from === "claude-code") continue; // the user's own project: its workers get the originals (project-work.ts)
    const m = PF.on() ? PF.manifestOf(p) : null;
    const repos = [...new Set([...(m ? PF.repos(m) : []), ...((p.repos ?? []) as string[])])];
    for (const r of repos) for (const n of NAMES) {
      const f = join(r.replace(/^~(?=\/)/, homedir()), n);
      const list = byFile.get(f) ?? [];
      if (!list.some((x) => x.id === p.id)) list.push({ id: p.id, name: p.name });
      byFile.set(f, list);
    }
  }
  return [{ file: userFile(), dest: "me" }, ...[...byFile].map(([file, dest]) => ({ file, dest }))];
}

export type Change = { source: Source; now: InstrUnit[]; added: InstrUnit[]; removed: InstrUnit[] };
/** 지문 견주기 (모델 없음). 파일이 없고 전에도 없었으면 건너뛴다. */
export function scan(state: State = read<State>(P.instrSources(), { files: {} })): Change[] {
  const out: Change[] = [];
  for (const s of sources()) {
    const text = readText(s.file), before = state.files?.[s.file]?.units;
    if (text === null && !before) continue;
    const now = text === null ? [] : units(text), had = new Set((before ?? []).map((u) => u.h)), has = new Set(now.map((u) => u.h));
    const added = now.filter((u) => !had.has(u.h)), removed = (before ?? []).filter((u) => !has.has(u.h));
    if (added.length || removed.length || !before) out.push({ source: s, now, added, removed });
  }
  return out;
}

/** 에이드 서랍에서 이 파일에서 옮겨 와 아직 출처가 달린 줄 */
function imported(file: string): { id: string; pack: string; text: string; h: string }[] {
  return (mem.packs() as any[]).flatMap((p) => (p.memories ?? [])
    .filter((m: any) => m.from?.file === file)
    .map((m: any) => ({ id: String(m.id ?? m.text.slice(0, 40)), pack: p.id, text: m.text, h: m.from.h })));
}

export const proposals = (): Proposal[] => read<Proposal[]>(P.instrProposals(), []);
const pid = () => `ip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** 한 파일의 바뀐 문단 → 제안. Opus의 답을 코드가 다시 맞춘다: 있는 문단·줄·프로젝트만, 답하지 않은 줄은 지움. */
async function one(c: Change, deps: { ask?: (s: string, p: string, sc: object) => Promise<any> }): Promise<Proposal[]> {
  const file = c.source.file, gone = new Set(c.removed.map((u) => u.h));
  const lines = imported(file).filter((l) => gone.has(l.h));
  if (!c.added.length && !lines.length) return [];
  const items = await fromInstructions({ file, dest: c.source.dest, added: c.added, removed: c.removed, lines }, deps);
  const at = new Date().toISOString(), added = new Map(c.added.map((u) => [u.h, u]));
  const dests = c.source.dest === "me" ? [{ id: "me", name: "나" }] : c.source.dest;
  const where = (name: string) => dests.find((d) => d.name.toLowerCase() === name.trim().toLowerCase() || d.id === name.trim().toLowerCase()) ?? dests[0];
  const out: Proposal[] = [], answered = new Set<string>();
  for (const it of items) {
    if (it.kind === "add") {
      const u = added.get(it.unit);
      if (!u || !it.line) continue;
      const d = where(it.pack);
      out.push({ id: pid(), at, status: "open", kind: "add", file, h: u.h, pack: d.id, packName: d.name, line: it.line, why: it.why, unitText: u.text });
      continue;
    }
    const l = lines.find((x) => x.id === it.target);
    if (!l || answered.has(l.id)) continue;
    answered.add(l.id);
    const u = it.kind === "update" ? added.get(it.unit) : undefined;
    const name = (mem.pack(l.pack) as any)?.name ?? l.pack;
    if (u && it.line) out.push({ id: pid(), at, status: "open", kind: "update", file, h: u.h, pack: l.pack, packName: l.pack === "me" ? L("나", "Me") : name, line: it.line, before: l.text, target: l.id, why: it.why, unitText: u.text });
    else out.push({ id: pid(), at, status: "open", kind: "delete", file, h: l.h, pack: l.pack, packName: l.pack === "me" ? L("나", "Me") : name, line: "", before: l.text, target: l.id, why: it.why || L("원본에서 그 문단이 사라졌어요", "That paragraph is gone from the original file") });
  }
  for (const l of lines) if (!answered.has(l.id)) {
    const name = l.pack === "me" ? L("나", "Me") : (mem.pack(l.pack) as any)?.name ?? l.pack;
    out.push({ id: pid(), at, status: "open", kind: "delete", file, h: l.h, pack: l.pack, packName: name, line: "", before: l.text, target: l.id, why: L("원본에서 그 문단이 사라졌어요", "That paragraph is gone from the original file") });
  }
  return out;
}

export type SyncResult = { files: number; made: number; closed: number; error?: string };
let chain: Promise<unknown> = Promise.resolve();
/** 견주고, 바뀐 파일만 Opus에 묻고, 제안을 쌓는다. 한 번에 하나씩 (켤 때와 세션 열 때가 겹쳐도). */
export function sync(deps: { ask?: (s: string, p: string, sc: object) => Promise<any> } = {}): Promise<SyncResult> {
  const job = chain.then(() => once(deps));
  chain = job.catch(() => {});
  return job;
}
async function once(deps: { ask?: (s: string, p: string, sc: object) => Promise<any> }): Promise<SyncResult> {
  const state = read<State>(P.instrSources(), { files: {} });
  state.files ??= {};
  const changes = scan(state), r: SyncResult = { files: changes.length, made: 0, closed: 0 };
  for (const c of changes) {
    let made: Proposal[];
    try { made = await one(c, deps); } catch (e: any) { r.error = String(e?.message ?? e).slice(0, 160); continue; } // 지문을 그대로: 다음에 다시
    const has = new Set(c.now.map((u) => u.h)), all = proposals();
    for (const p of all) if (p.status === "open" && p.file === c.source.file && p.kind !== "delete" && !has.has(p.h)) { p.status = "gone"; p.decidedAt = new Date().toISOString(); r.closed++; }
    // 같은 줄에 열린 고침·지움이 또 오면 새 것만 남긴다
    for (const n of made) for (const p of all) if (p.status === "open" && n.target && p.target === n.target) { p.status = "gone"; p.decidedAt = new Date().toISOString(); r.closed++; }
    write(P.instrProposals(), [...all, ...made].slice(-300));
    r.made += made.length;
    if (c.now.length) state.files[c.source.file] = { units: c.now, at: new Date().toISOString() };
    else delete state.files[c.source.file];
    write(P.instrSources(), state);
  }
  return r;
}

/** 코드를 고치는 역할이 받는 저장소 지침 원본. 에이드 공통 규칙이 우선이라는 머리말과 함께. */
const RAW_RULE = "사용자가 이 저장소에서 Claude Code에게 적어 둔 지침 원본이야. 이 저장소의 코드를 고칠 때 따르되, 에이드 공통 규칙과 어긋나면 에이드 공통 규칙이 우선이야.";
export function rawBlock(repos: string[]): { text: string; files: string[] } {
  const parts: string[] = [], files: string[] = [];
  for (const r of repos) for (const n of NAMES) {
    const f = join(r, n), t = readText(f)?.trim();
    if (!t) continue;
    files.push(f);
    parts.push(`${f}${t.length > RAW_CAP ? ` (앞 ${RAW_CAP.toLocaleString()}자)` : ""}\n${t.slice(0, RAW_CAP)}`);
  }
  return { text: parts.length ? `[이 저장소의 Claude Code 지침] ${RAW_RULE}\n${parts.join("\n\n")}` : "", files };
}
