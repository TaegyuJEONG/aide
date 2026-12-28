// Memory port (read): reads Aide's memory drawer. Architecture v0.5 sections 3 and 7.
//   Under AIDE_HOME (default ~/.aide) (the locations of me, packs and the journal are in aide-paths.ts):
//     me/me.json         me · tastes, routines, speech habits
//     today.json         today's briefing (later the back end will prepare it in the morning)
//     projects/<id>/     pack card (project.json) + shared memory (shared/) + per-role memory (roles/<role>/)
//     scenario.json      judgment lines used as a stand-in when there is no role session yet (demo only, to be removed later)
//     mail.json          mail threads to reply to and the reply text (for now only in the demo drawer. Later the role session writes the text)
//     pace.json          the minimum time (ms) one tool line takes (demo drawer only: so it looks like the speed of a real AI working. 0 if absent)
// Returns an empty value if a file is missing. What it doesn't know, Aide can just ask.
import { appendFileSync, closeSync, openSync, readSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as P from "./aide-paths.js";
import { hidden } from "./user-projects.js";

// Drawer location: environment variable AIDE_HOME > aideHome in config/settings.json > ~/.aide. The location of each individual file is in aide-paths.ts
export const AIDE_HOME = P.AIDE_HOME;

export type Taste = { name: string; aliases?: string[]; url?: string; query?: string }; // aliases: names it is called by in Hangul (e.g., "로파이", "lo-fi")
export type Me = { name?: string; tastes: Taste[]; showTastes?: number };
export type Memory = { id?: string; text: string; role?: string; at?: string; source?: string; from?: { file: string; h: string } }; // id: line number, attached on save (aide-paths.ts). from: the origin of a line moved over from Claude Code instructions (instr-sources.ts)
export type Pack = {
  id: string;
  name: string;
  aliases: string[];
  summary?: string;
  stats?: { label: string; value: string }[];
  memories: Memory[];
  places?: Record<string, string>; // Where this pack's work is done (address, run command)
  repos?: string[]; // Repositories where the role session is opened (the first is the main repository, the rest go in --add-dir)
  roles?: string[];
};
export type BriefItem = { id?: string; pack: string; text: string; source?: string; blocking?: boolean; mock?: boolean; done?: boolean };
export type Today = { title?: string; items: BriefItem[] };

function read<T>(rel: string, fallback: T): T {
  const p = join(AIDE_HOME(), rel);
  if (!existsSync(p)) return fallback;
  try {
    return { ...fallback, ...JSON.parse(readFileSync(p, "utf8")) };
  } catch {
    return fallback;
  }
}

export const me = (): Me => { try { return { tastes: [], ...JSON.parse(readFileSync(P.meFile(), "utf8")) }; } catch { return { tastes: [] }; } };
export const today = (): Today => read<Today>("today.json", { items: [] });
export const scenario = (): Record<string, any> => read<Record<string, any>>("scenario.json", {});

export type Mail = { id?: string; pack?: string; from?: string; subject?: string; thread?: string; reply?: string; say?: { open?: string; drafting?: string; draft?: string; sent?: string } };
export const mail = (): Mail => read<Mail>("mail.json", {});

/** Staging pace: the minimum time (ms) the work with this name takes. 0 since a real drawer doesn't have it. */
export const pace = (key?: string): number =>
  process.env.AIDE_PACE === "0" || !key ? 0 : Number(read<Record<string, unknown>>("pace.json", {})[key]) || 0; // AIDE_PACE=0: turn off the staging pace, as the checker does

export function pack(id: string): Pack | null {
  const p = P.loadPack(id) as Partial<Pack> | null;
  return p ? { name: id, ...p, aliases: p.aliases ?? [], memories: p.memories ?? [], id: id.toLowerCase() } : null;
}

export function packs(): Pack[] {
  // the user's own project that is switched off now is not there for anyone (src/user-projects.ts); its files stay
  return P.packIds().map((id) => pack(id)).filter((p): p is Pack => !!p && !hidden(p));
}

/** Find memory: among the memories of a pack (and role), the lines that share many words with the question. Returns the source (drawer) with them. */
export function recall(packId: string, opts: { role?: string; query?: string } = {}): (Memory & { drawer: string })[] {
  const p = pack(packId);
  if (!p) return [];
  const words = (opts.query ?? "").toLowerCase().split(/[^a-z0-9가-힣]+/).filter((w) => w.length > 2);
  return p.memories
    .filter((m) => !opts.role || !m.role || m.role.toLowerCase() === opts.role.toLowerCase())
    .map((m) => ({ m, score: words.filter((w) => m.text.toLowerCase().includes(w)).length }))
    .sort((a, b) => b.score - a.score)
    .map(({ m }) => ({ ...m, drawer: [p.name, m.role].filter(Boolean).join(" · ") }));
}

// ── Memory port (write): record · find · tidy · fix (architecture section 7). Files underneath, to be swapped out later for Hindsight or the like.

export type LogEntry = { at: string; pack?: string; role?: string; text: string; url?: string; source?: string; kind?: string };
const now = () => new Date().toISOString();
export function writePack(p: Pack) {
  P.savePack(p.id, p);
}

/** Find by pack name or alias */
export function findPack(name?: string): Pack | null {
  if (!name) return null;
  const n = name.toLowerCase().trim();
  return packs().find((p) => p.id === n || p.name.toLowerCase() === n || p.aliases.some((a) => a.toLowerCase() === n)) ?? null;
}

/** One journal line: something that happened. If the original is elsewhere, point to it with url/source. */
export function log(e: Omit<LogEntry, "at"> & { at?: string }): LogEntry {
  const entry = { at: e.at ?? now(), ...e } as LogEntry;
  const f = P.journal();
  mkdirSync(join(f, ".."), { recursive: true });
  appendFileSync(f, JSON.stringify(entry) + "\n");
  return entry;
}

/** Change lines of the journal in place (same count and order, so #n stays). Others append to the file at any time (another
 *  process too: Command Center's actions), so what arrives while it is rewritten is read from the old file after the rename
 *  and appended to the new one. `change` returns the new line, or null to leave it. Returns how many lines changed. */
function rewriteJournal(change: (line: string) => string | null): number {
  const f = P.journal();
  if (!existsSync(f)) return 0;
  const fd = openSync(f, "r");
  try {
    const all = readFileSync(fd);
    const cut = all.lastIndexOf(10) + 1; // a line still being written is left to the tail
    let n = 0;
    const out = all.subarray(0, cut).toString("utf8").split("\n").map((l) => {
      let to: string | null = null;
      try { to = l ? change(l) : null; } catch {} // a broken line stays as it is
      if (to === null) return l;
      n++;
      return to;
    });
    if (!n) return 0;
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, out.join("\n"));
    renameSync(tmp, f);
    // a writer that opened the old file just before the rename may not have written yet: give it a moment before reading
    // the tail (without it 1 line in 6000 was lost under four writers, scripts/stress-journal.mts)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    const rest: Buffer[] = [], chunk = Buffer.alloc(65536);
    for (let at = cut, got = 0; (got = readSync(fd, chunk, 0, chunk.length, at)) > 0; at += got) rest.push(Buffer.from(chunk.subarray(0, got)));
    if (rest.length) appendFileSync(f, Buffer.concat(rest));
    return n;
  } finally { closeSync(fd); }
}

/** A work session closed: its journal lines point to the kept folder from now on (the open session's own file is deleted when it
 *  is tidied). Lines carry `work` (the session's id); a role's own file (`record`) is inside that folder as a copy. Returns how
 *  many lines changed. */
export function relinkSession(work: string, to: string): number {
  if (!work || !to) return 0;
  return rewriteJournal((l) => {
    if (!l.includes(work)) return null;
    const e = JSON.parse(l);
    if (e.work !== work || e.session === to) return null;
    e.session = to; delete e.record;
    return JSON.stringify(e);
  });
}

/** A role that already has its end line (it was continued) took more requests: they are added to that line. */
export function addRequests(task: string, ids: string[]): number {
  return rewriteJournal((l) => {
    if (!l.includes(task)) return null;
    const e = JSON.parse(l);
    if (e.task !== task || e.kind !== "role-end" || ids.every((i) => e.requests?.includes(i))) return null;
    e.requests = [...new Set([...(e.requests ?? []), ...ids])];
    return JSON.stringify(e);
  });
}

export function readLog(opts: { pack?: string; since?: string; limit?: number } = {}): LogEntry[] {
  const f = P.journal();
  if (!existsSync(f)) return [];
  const out: LogEntry[] = [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    try {
      const e = JSON.parse(l) as LogEntry;
      if (opts.pack && (e.pack ?? "").toLowerCase() !== opts.pack.toLowerCase()) continue;
      if (opts.since && e.at < opts.since) continue;
      out.push(e);
    } catch {}
  }
  return out.slice(-(opts.limit ?? 200));
}

/** Record: one line of memory in a pack (+role). Creates the pack if it doesn't exist. If me, the me drawer. */
export function retain(packName: string, text: string, opts: { role?: string; source?: string } = {}): { drawer: string; memory: Memory } {
  const memory: Memory = { text, at: now().slice(0, 10), ...(opts.role ? { role: opts.role } : {}), ...(opts.source ? { source: opts.source } : {}) };
  let p = findPack(packName);
  if (!p) p = { id: packName.toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-"), name: packName, aliases: [], memories: [] };
  p.memories.push(memory);
  writePack(p);
  return { drawer: [p.name, opts.role].filter(Boolean).join(" · "), memory };
}

/** Search: lines with overlapping words in all pack memories + the journal. Most recent first. (0 tokens, code search) */
export function search(query: string, opts: { pack?: string; role?: string; limit?: number } = {}) {
  const words = query.toLowerCase().split(/[^a-z0-9가-힣]+/).filter((w) => w.length > 1);
  const score = (t: string) => words.filter((w) => t.toLowerCase().includes(w)).length;
  const mem = packs()
    .filter((p) => !opts.pack || p.id === findPack(opts.pack)?.id)
    .flatMap((p) => p.memories.map((m, i) => ({ kind: "memory" as const, drawer: [p.name, m.role].filter(Boolean).join(" · "), index: i, pack: p.id, ...m })))
    .filter((m) => !opts.role || !m.role || m.role.toLowerCase() === opts.role.toLowerCase());
  const logs = readLog({ pack: opts.pack ? findPack(opts.pack)?.name ?? opts.pack : undefined, limit: 2000 }).map((e) => ({ kind: "log" as const, drawer: "Log", ...e }));
  const all = [...mem, ...logs].map((x) => ({ x, s: score(`${x.text} ${(x as any).source ?? ""} ${(x as any).url ?? ""}`) }));
  const hits = words.length ? all.filter((a) => a.s > 0) : all;
  return hits
    .sort((a, b) => b.s - a.s || String((b.x as any).at ?? "").localeCompare(String((a.x as any).at ?? "")))
    .slice(0, opts.limit ?? 12)
    .map((a) => a.x);
}

/** Fix: change one memory line (text) or delete it (text=null) */
export function edit(packName: string, index: number, text: string | null): boolean {
  const p = findPack(packName);
  if (!p || !p.memories[index]) return false;
  if (text === null) p.memories.splice(index, 1);
  else {
    // A line fixed on the Aide side belongs to Aide: detach the source it was brought over from in the instructions, so it isn't overwritten even if the original changes (section 15)
    const rest = { ...p.memories[index] };
    delete (rest as any).from;
    p.memories[index] = { ...rest, text, at: now().slice(0, 10) };
  }
  writePack(p);
  return true;
}

/** The small table of contents the front end always holds: me, one line per pack card, recent journal */
export function frontContext(): string {
  const m = me() as any;
  const lines = ["[나]", ...(m.name ? [`Name: ${m.name}`] : []), ...((m.notes ?? []) as string[]).map((n) => `- ${n}`)];
  lines.push("[Packs] (pack = a group of projects, roles = PM/Coder/Designer/Marketer/BD)");
  for (const p of packs()) {
    lines.push(`- ${p.name} (${[p.id, ...p.aliases].join(", ")}): ${p.summary ?? ""}${p.repos?.length ? ` · Repos ${p.repos.join(", ")}` : ""}`);
    for (const [k, v] of Object.entries(p.places ?? {})) lines.push(`    ${k}: ${v}`);
    // The front end also knows the pack's shared memories (so it doesn't ask again about things already decided before handing off to a role)
    for (const m of (p.memories ?? []).filter((m) => !m.role)) lines.push(`    · ${m.text}`);
  }
  const recent = readLog({ limit: 8 });
  if (recent.length) {
    lines.push("[Recent log]");
    for (const e of recent) lines.push(`- ${e.at.slice(0, 16).replace("T", " ")} ${e.pack ? `[${e.pack}] ` : ""}${e.text}${e.url ? ` → ${e.url}` : ""}`);
  }
  return lines.join("\n");
}
