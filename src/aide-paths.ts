// Where Aide's memory files live: every path is set here in one place (Python counterpart: command-center/aide/aidepaths.py).
// Library/Caches/aide, the bundle id and the signing name stay as they are because of macOS permissions.
//
// Under ~/.aide (or AIDE_HOME), organized by project since 2026-12-03:
//   me/me.json                 me: name, preferences, speech habits
//   me/memories.json           the "me" drawer: memories shared by all projects
//   me/journal.jsonl           journal: one line per thing done (formerly log.jsonl)
//   me/sessions/               closed work sessions (session lines in the journal point to them)
//   projects/<id>/project.json             project (=pack): name, aliases, summary, repository, roles, places
//   projects/<id>/shared/memories.json     memories every role reads
//   projects/<id>/roles/<역할>/memories.json  one role's memories (folder name = role name in lowercase-dash form)
//   projects/jobsearch/shared/profile.json, roles/application-writer/{qa.jsonl, appeal.md}, files/, applications/
//   me/memory-ids.json         memory line numbers: the last number used for each prefix (me, project id, role)
//
// Drawers not yet moved (the old layout with profile.json, packs/*.json, log.jsonl at the top: night drawer, test drawer) still work as they are:
// legacy() decides once for the whole drawer, and if it is the old layout, every path is in the old place.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { settings } from "./settings.js";

export const AIDE_HOME = () =>
  resolve((process.env.AIDE_HOME ?? (settings() as any).aideHome ?? join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));

export const JOBSEARCH = "jobsearch";
export const WRITER = "Application Writer";
export const roleSlug = (name: string) => String(name ?? "").toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-").replace(/^-+|-+$/g, "") || "role";

const H = () => AIDE_HOME();
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
/** Is this a moved drawer: new layout if projects/ or me/ exists */
export const moved = () => isDir(join(H(), "projects")) || isDir(join(H(), "me"));
/** Is this drawer still in the old layout: decided once for the whole drawer (not separately per file). Old layout if it hasn't been moved and has old files at the top.
 *  An empty new drawer is the new layout. */
export const legacy = () => !moved() && ["profile.json", "log.jsonl", "packs", "me.json", "qa.jsonl"].some((n) => existsSync(join(H(), n)));
const orOld = (nu: string, old: string) => (legacy() ? old : nu);

export const meDir = () => join(H(), "me");
export const meFile = () => orOld(join(meDir(), "me.json"), join(H(), "me.json"));
export const meMemories = () => orOld(join(meDir(), "memories.json"), join(H(), "packs", "me.json"));
export const journal = () => orOld(join(meDir(), "journal.jsonl"), join(H(), "log.jsonl"));
export const sessionsDir = () => orOld(join(meDir(), "sessions"), join(H(), "sessions"));
/** The memory gate (memory-gate.ts): Opus's judgment records, and things said that haven't been put in yet because Opus couldn't be called */
export const gateLog = () => join(meDir(), "memory-gate.jsonl");
export const gateHeld = () => join(meDir(), "memory-held.jsonl");
/** Last value of the memory line numbers ('memory line numbers' below) */
export const memoryIds = () => join(meDir(), "memory-ids.json");
/** Bringing over Claude Code instructions (instr-sources.ts): paragraph fingerprints of the instruction files, and suggestions for the user to accept or discard */
export const instrSources = () => join(meDir(), "instr-sources.json");
export const instrProposals = () => join(meDir(), "instr-proposals.json");

export const projectsDir = () => join(H(), "projects");
export const projectDir = (id: string) => join(projectsDir(), id.toLowerCase());
export const sharedDir = (id: string) => join(projectDir(id), "shared");
export const roleDir = (id: string, role: string) => join(projectDir(id), "roles", roleSlug(role));

export const profile = () => orOld(join(sharedDir(JOBSEARCH), "profile.json"), join(H(), "profile.json"));
export const qa = () => orOld(join(roleDir(JOBSEARCH, WRITER), "qa.jsonl"), join(H(), "qa.jsonl"));
export const appeal = () => orOld(join(roleDir(JOBSEARCH, WRITER), "appeal.md"), join(H(), "appeal.md"));
export const filesDir = () => orOld(join(projectDir(JOBSEARCH), "files"), join(H(), "files"));
export const applicationsDir = () => orOld(join(projectDir(JOBSEARCH), "applications"), join(H(), "applications"));

const readJson = <T>(p: string, fallback: T): T => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; } };
const writeJson = (p: string, data: unknown) => {
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p + ".tmp", JSON.stringify(data, null, 2) + "\n");
  renameSync(p + ".tmp", p);
};

// ── Memory line numbers (D39): each line has id "<prefix>-<number>". The prefix is me for me, the project id for project-shared, and the role folder name for a role.
//   Numbers are counted once per prefix (the Coders of two projects share it too). The last value is written to memory-ids.json first, then the line: a deleted number
//   never comes up again. An existing id stays as is through edits and moves. Python counterpart: command-center/aide/aidepaths.py (same files, same lock)
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** So that Aide and the command center (a different process) don't issue the same number. A lock older than 10 seconds is dead */
function locked<T>(run: () => T): T {
  const lock = join(meDir(), "memory-ids.lock");
  mkdirSync(meDir(), { recursive: true });
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, "wx")); break; } catch (e: any) {
      if (e?.code !== "EEXIST" || i > 200) throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { force: true }); } catch {}
      sleep(10);
    }
  }
  try { return run(); } finally { rmSync(lock, { force: true }); }
}
const memoryFiles = (): string[] => {
  const ids = isDir(projectsDir()) ? readdirSync(projectsDir()).sort() : [];
  return [join(meDir(), "memories.json"), ...ids.flatMap((id) => {
    const rd = join(projectDir(id), "roles");
    return [join(sharedDir(id), "memories.json"), ...(isDir(rd) ? readdirSync(rd).sort().map((s) => join(rd, s, "memories.json")) : [])];
  })].filter((f) => existsSync(f));
};
const rowsOf = (data: any): any[] => (Array.isArray(data) ? data : Array.isArray(data?.memories) ? data.memories : []);
const numberOf = (id: unknown, prefix: string) => {
  const s = String(id ?? "");
  return s.startsWith(prefix + "-") && /^\d+$/.test(s.slice(prefix.length + 1)) ? Number(s.slice(prefix.length + 1)) : 0;
};
/** Attaches numbers to lines without one (directly on that object). If it can't (the last-value file is broken, locking fails), leaves them as is: the next write attaches them.
 *  A memory write never fails because of numbers. */
function assign(rows: { m: any; prefix: string }[]) {
  const need = rows.filter((r) => !r.m.id);
  if (!need.length) return;
  try {
    locked(() => {
      const f = memoryIds();
      let last: Record<string, number> = {};
      if (existsSync(f)) last = JSON.parse(readFileSync(f, "utf8"));
      // If there is no last-value file, count from all drawers
      const seen = existsSync(f) ? rows.map((r) => r.m) : [...rows.map((r) => r.m), ...memoryFiles().flatMap((x) => rowsOf(readJson<any>(x, [])))];
      const given = need.map(({ prefix }) => (last[prefix] = Math.max(Number(last[prefix]) || 0, ...seen.map((m) => numberOf(m?.id, prefix))) + 1));
      writeJson(f, last);
      need.forEach(({ m, prefix }, i) => { m.id = `${prefix}-${given[i]}`; });
    });
  } catch (e: any) {
    console.log(`  (Couldn't assign memory IDs: ${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/** Attaches numbers to all lines that currently lack one. Rewrites only memory files, and only adds the id field to lines. Returns the count attached.
 *  Lines left by old code get them here too (when making role cards, scripts/number-memories.mts) */
export function numberAll(): number {
  if (legacy()) return 0;
  const files = memoryFiles().flatMap((path) => {
    const data = readJson<any>(path, null);
    const [kind, id, , slug] = relative(H(), path).split(sep);
    const prefix = kind === "me" ? "me" : slug && slug !== "memories.json" ? slug : id;
    const rows = rowsOf(data).filter((m) => m && typeof m === "object" && !m.id).map((m) => ({ m, prefix }));
    return rows.length ? [{ path, data, rows }] : [];
  });
  const all = files.flatMap((x) => x.rows);
  assign(all);
  for (const x of files) {
    if (!x.rows.some((r) => r.m.id)) continue;
    const first = (m: any) => (m.id ? { id: m.id, ...m } : m);
    writeJson(x.path, Array.isArray(x.data) ? x.data.map(first) : { ...x.data, memories: x.data.memories.map(first) });
  }
  return all.filter((r) => r.m.id).length;
}

/** Answers to pack setup questions (projects/<id>/setup.json, 2026-12-07 pack separation stage 2): paths on my Mac that the user picked on the command center pack card */
export const setupAnswers = (id: string): Record<string, string> => readJson<any>(join(projectDir(id), "setup.json"), {})?.answers ?? {};
/** The profile's files (resume path, etc.). If there is a setup answer (path), the setup answer wins for that field. Empty value if none */
export const profileFiles = (): Record<string, string> => {
  const paths = Object.fromEntries(Object.entries(legacy() ? {} : setupAnswers(JOBSEARCH)).filter(([, v]) => typeof v === "string" && /^[~/]/.test(v)));
  return { ...(readJson<any>(profile(), {}).files ?? {}), ...paths };
};

/** All project ids, followed by "me" */
export function packIds(): string[] {
  if (legacy()) {
    const d = join(H(), "packs");
    return isDir(d) ? readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort() : [];
  }
  const ids = isDir(projectsDir()) ? readdirSync(projectsDir()).filter((d) => existsSync(join(projectsDir(), d, "project.json"))).sort() : [];
  return existsSync(meMemories()) ? [...ids, "me"] : ids;
}

/** One pack in the old single-file shape ({name, aliases, roles, memories: [...]}; role memories have role attached). null if none */
export function loadPack(id: string): any | null {
  id = id.toLowerCase();
  if (legacy()) {
    const p = readJson<any>(join(H(), "packs", `${id}.json`), null);
    return p && { name: id, aliases: [], ...p, memories: p.memories ?? [] };
  }
  if (id === "me") {
    const m = readJson<any>(meMemories(), null);
    return m && { name: "me", aliases: [], ...m, memories: m.memories ?? [] };
  }
  const meta = readJson<any>(join(projectDir(id), "project.json"), null);
  if (!meta) return null;
  const mems: any[] = [...readJson<any[]>(join(sharedDir(id), "memories.json"), [])];
  const names = new Map<string, string>((meta.roles ?? []).map((r: string) => [roleSlug(r), r]));
  const rd = join(projectDir(id), "roles");
  const slugs = [...names.keys()];
  if (isDir(rd)) for (const s of readdirSync(rd).sort()) if (isDir(join(rd, s)) && !slugs.includes(s)) slugs.push(s);
  for (const s of slugs) for (const m of readJson<any[]>(join(rd, s, "memories.json"), [])) mems.push({ ...m, role: m.role ?? names.get(s) ?? s });
  return { name: id, aliases: [], ...meta, memories: mems };
}

/** Writes a pack again: meta goes to project.json, memories are split into shared/ and roles/<역할>/ */
export function savePack(id: string, pack: any) {
  id = id.toLowerCase();
  const { memories = [], id: _drop, ...meta } = pack ?? {};
  if (legacy()) return writeJson(join(H(), "packs", `${id}.json`), { ...meta, memories });
  assign(memories.map((m: any) => ({ m, prefix: id === "me" ? "me" : m.role ? roleSlug(m.role) : id })));
  if (id === "me") return writeJson(join(meDir(), "memories.json"), { ...meta, memories });
  writeJson(join(projectDir(id), "project.json"), meta);
  writeJson(join(sharedDir(id), "memories.json"), memories.filter((m: any) => !m.role));
  const by = new Map<string, any[]>();
  for (const m of memories) if (m.role) by.set(roleSlug(m.role), [...(by.get(roleSlug(m.role)) ?? []), m]);
  const rd = join(projectDir(id), "roles");
  const had = isDir(rd) ? readdirSync(rd).filter((s) => existsSync(join(rd, s, "memories.json"))) : [];
  for (const s of new Set([...by.keys(), ...had])) writeJson(join(rd, s, "memories.json"), by.get(s) ?? []);
}
