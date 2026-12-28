// Bringing over Claude Code instructions (2026-12-09, docs/spec/15-instr-import.md).
//   Aide does not read CLAUDE.md·AGENTS.md whole (--setting-sources ""). Instead
//   1. at startup and when the main session opens, it compares the paragraph fingerprints of the instruction files with last time's (me/instr-sources.json),
//   2. only when there are changed paragraphs, it asks the import branch of the memory gate (Opus) (memory-gate.ts fromInstructions),
//   3. and it piles up add, edit, and delete proposals in me/instr-proposals.json. The user accepts or discards them in the command center (cc/instr.py).
//   Roles that edit code separately receive the original repository instructions (rawBlock, cc/packs.ts).
//   The user's Claude Code settings (settings.json) are not looked at.
import { L } from "./lang.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as P from "./aide-paths.js";
import * as mem from "./aide-memory.js";
import * as PF from "./cc/packfolder.js";
import { fromInstructions, type InstrItem, type InstrUnit } from "./memory-gate.js";

/** Instruction text files that Claude Code reads on top of a repository (settings.json is not included) */
export const NAMES = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];
const MAX_CHARS = 40_000; // the end of the text looked at in one file
export const RAW_CAP = 6_000; // the leading part of one original file put on the role card (same size as the auto memory index)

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

/** Splitting paragraphs: blank lines, and one paragraph per list item. A heading is not a paragraph but the head of the paragraph after it. Nothing is split inside a code fence. */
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

/** The files looked at and where they go: global CLAUDE.md → me, a project repository's instructions → the projects that use that repository */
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
/** Comparing fingerprints (no model). A file that is missing now and was missing before is skipped. */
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

/** Lines in Aide's drawers that were brought over from this file and still carry their source */
function imported(file: string): { id: string; pack: string; text: string; h: string }[] {
  return (mem.packs() as any[]).flatMap((p) => (p.memories ?? [])
    .filter((m: any) => m.from?.file === file)
    .map((m: any) => ({ id: String(m.id ?? m.text.slice(0, 40)), pack: p.id, text: m.text, h: m.from.h })));
}

export const proposals = (): Proposal[] => read<Proposal[]>(P.instrProposals(), []);
const pid = () => `ip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** One file's changed paragraphs → proposals. The code checks Opus's answer again: only existing paragraphs, lines and projects, and lines it did not answer for are removed. */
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
/** Compare, ask Opus about changed files only, and pile up proposals. One at a time (even if startup and session opening overlap). */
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
    try { made = await one(c, deps); } catch (e: any) { r.error = String(e?.message ?? e).slice(0, 160); continue; } // leave the fingerprints as they are: try again next time
    const has = new Set(c.now.map((u) => u.h)), all = proposals();
    for (const p of all) if (p.status === "open" && p.file === c.source.file && p.kind !== "delete" && !has.has(p.h)) { p.status = "gone"; p.decidedAt = new Date().toISOString(); r.closed++; }
    // if another open edit or delete comes for the same line, keep only the new one
    for (const n of made) for (const p of all) if (p.status === "open" && n.target && p.target === n.target) { p.status = "gone"; p.decidedAt = new Date().toISOString(); r.closed++; }
    write(P.instrProposals(), [...all, ...made].slice(-300));
    r.made += made.length;
    if (c.now.length) state.files[c.source.file] = { units: c.now, at: new Date().toISOString() };
    else delete state.files[c.source.file];
    write(P.instrSources(), state);
  }
  return r;
}

/** The original repository instructions that roles editing code receive. Comes with a preamble saying Aide's common rules take priority. */
const RAW_RULE = "These are the original instructions the user wrote for Claude Code in this repository. Follow them when changing this repository's code, but where they conflict with Aide's common rules, Aide's common rules take priority.";
export function rawBlock(repos: string[]): { text: string; files: string[] } {
  const parts: string[] = [], files: string[] = [];
  for (const r of repos) for (const n of NAMES) {
    const f = join(r, n), t = readText(f)?.trim();
    if (!t) continue;
    files.push(f);
    parts.push(`${f}${t.length > RAW_CAP ? ` (first ${RAW_CAP.toLocaleString()} characters)` : ""}\n${t.slice(0, RAW_CAP)}`);
  }
  return { text: parts.length ? `[Claude Code instructions for this repository] ${RAW_RULE}\n${parts.join("\n\n")}` : "", files };
}
