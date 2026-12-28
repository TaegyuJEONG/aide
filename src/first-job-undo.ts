// Undo for a fix: a copy of the project as it was, taken before Claude Code starts, and a way to put back exactly what the
// job changed. Git is not relied on: files git ignores, files never saved and the user's own unsaved edits count the same.
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve, sep } from "node:path";
import { hasGit } from "./first-run-talk.js";

/** Folders no copy is taken of: tools' own stores, which are large and can be made again. */
export const SKIPPED = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".next", ".nuxt", "target", ".cache"]);
const MAX_FILES = 20_000, MAX_BYTES = 500_000_000;

export type Entry = { type: "f" | "l"; mark: string; mode: number };
export type Snap = { cwd: string; files: Record<string, Entry>; dirs: string[]; git?: { head: string; index: string; file: string; history?: History } };
/** Where the version history stands: the branch HEAD is on, every ref, and the stash entries (newest first) */
export type History = { on: string; head: string; refs: Record<string, string>; stash: string[] };
export type Change = { rel: string; kind: "changed" | "created" | "deleted"; /** how it was left by the job ("" = gone) */ after: string };

const hash = (b: Buffer | string) => createHash("sha1").update(b).digest("hex");
/** When a tool of the job was at work: [from, to], to 0 while it still is. The clock of the disk and the news of the tool are a
 *  little apart, so each end has some room. */
export type Span = [number, number];
const ROOM = 1000;
const during = (at: number, spans: Span[]) => spans.some(([a, b]) => at >= a - ROOM && (!b || at <= b + ROOM));
function entry(f: string): Entry | null {
  let s;
  try { s = lstatSync(f); } catch { return null; }
  if (s.isSymbolicLink()) return { type: "l", mark: readlinkSync(f), mode: 0 };
  if (!s.isFile()) return null;
  return { type: "f", mark: hash(readFileSync(f)), mode: s.mode & 0o777 };
}
const same = (a: Entry | null | undefined, b: Entry | null | undefined) => (!a && !b) || (!!a && !!b && a.type === b.type && a.mark === b.mark && a.mode === b.mode);
const sign = (e: Entry | null) => (e ? `${e.type}:${e.mode}:${e.mark}` : "");

function walk(cwd: string): { files: string[]; dirs: string[]; bytes: number } {
  const files: string[] = [], dirs: string[] = [];
  let bytes = 0;
  const go = (rel: string) => {
    for (const e of readdirSync(join(cwd, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIPPED.has(e.name)) { dirs.push(r); go(r); } continue; }
      if (e.name === ".DS_Store" || !(e.isFile() || e.isSymbolicLink())) continue;
      files.push(r);
      if (e.isFile()) bytes += lstatSync(join(cwd, r)).size;
      if (files.length > MAX_FILES || bytes > MAX_BYTES) throw new Error("too big");
    }
  };
  go("");
  return { files, dirs, bytes };
}

const git = (cwd: string, args: string[]) => (hasGit() ? spawnSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], { encoding: "utf8", timeout: 15_000 }) : { status: 1, stdout: "" });
const out = (cwd: string, ...args: string[]) => { const r = git(cwd, args); return r.status === 0 ? String(r.stdout).trim() : ""; };
const lines = (t: string) => t.split("\n").filter(Boolean);
export function history(cwd: string): History | null {
  if (git(cwd, ["rev-parse", "--git-dir"]).status !== 0) return null;
  return { on: out(cwd, "symbolic-ref", "-q", "HEAD"), head: out(cwd, "rev-parse", "-q", "--verify", "HEAD"),
    refs: Object.fromEntries(lines(out(cwd, "for-each-ref", "--format=%(refname) %(objectname)")).filter((l) => !l.startsWith("refs/stash ") && !l.startsWith("refs/remotes/")).map((l) => l.split(" ") as [string, string])),
    stash: lines(out(cwd, "stash", "list", "--format=%H")) };
}
const sameHistory = (a: History, b: History) => a.on === b.on && a.head === b.head && JSON.stringify(a.refs) === JSON.stringify(b.refs) && a.stash.join() === b.stash.join();
/** Did the history change since the copy was taken? */
export function moved(snap: Snap): boolean {
  const was = snap.git?.history, now = was && history(snap.cwd);
  return !!was && !!now && !sameHistory(was, now);
}
/** Written when the job ends: how it left the history, and when its tools ran */
export function left(store: string, spans: Span[]) {
  const snap = loadSnap(store);
  if (snap && moved(snap)) writeFileSync(join(store, "history.json"), JSON.stringify({ after: history(snap.cwd), spans }));
}
/** Puts the history back, only when that is safe: it is as the job left it, what is new in it was made while the job's tools
 *  ran, and nothing was taken out of the stash. Files are not touched here. */
function rewind(store: string, snap: Snap): "" | "restored" | "left" {
  if (!moved(snap)) return "";
  const was = snap.git!.history!, now = history(snap.cwd)!;
  let end: { after: History; spans: Span[] } | null = null;
  try { end = JSON.parse(readFileSync(join(store, "history.json"), "utf8")); } catch {}
  const extra = now.stash.length - was.stash.length;
  if (!end || !sameHistory(end.after, now) || extra < 0 || now.stash.slice(extra).join() !== was.stash.join()) return "left";
  const fresh = [...now.stash.slice(0, extra), ...Object.entries(now.refs).filter(([r, v]) => was.refs[r] !== v).map(([, v]) => v), ...(now.head && now.head !== was.head ? [now.head] : [])];
  const made = (sha: string) => { const at = Number(out(snap.cwd, "log", "-1", "--format=%ct", sha)) * 1000; return end!.spans.some(([a, b]) => at >= a - 2000 && (!b || at <= b + 2000)); };
  if (!fresh.every((sha) => Object.values(was.refs).includes(sha) || sha === was.head || made(sha))) return "left";
  const run = (...a: string[]) => git(snap.cwd, a).status === 0;
  let ok = true;
  for (let i = 0; i < extra; i++) ok = run("stash", "drop", "-q") && ok;
  if (was.on) ok = run("symbolic-ref", "HEAD", was.on) && ok;
  else if (was.head) ok = run("update-ref", "--no-deref", "HEAD", was.head) && ok;
  for (const r of new Set([...Object.keys(was.refs), ...Object.keys(now.refs)])) if (was.refs[r] !== now.refs[r]) ok = (was.refs[r] ? run("update-ref", r, was.refs[r]) : run("update-ref", "-d", r)) && ok;
  return ok && sameHistory(was, history(snap.cwd)!) ? "restored" : "left";
}
function gitMark(cwd: string): { head: string; index: string; file: string } | undefined {
  const file = git(cwd, ["rev-parse", "--git-path", "index"]);
  if (file.status !== 0) return undefined;
  return { head: String(git(cwd, ["rev-parse", "HEAD"]).stdout).trim(), index: hash(String(git(cwd, ["ls-files", "-s"]).stdout)), file: resolve(cwd, String(file.stdout).trim()) };
}

/** Copies the project into `store` (on the Mac's disk a copy takes no room until a file changes). Throws when it is too big
 *  to promise an undo. */
export function snapshot(cwd: string, store: string): Snap {
  const root = realpathSync(cwd), w = walk(root);
  rmSync(store, { recursive: true, force: true });
  mkdirSync(join(store, "files"), { recursive: true, mode: 0o700 });
  const mark = gitMark(root);
  const snap: Snap = { cwd: root, files: {}, dirs: w.dirs, git: mark && { ...mark, history: history(root) ?? undefined } };
  for (const rel of w.files) {
    const e = entry(join(root, rel));
    if (!e) continue;
    snap.files[rel] = e;
    if (e.type === "f") {
      mkdirSync(dirname(join(store, "files", rel)), { recursive: true });
      copyFileSync(join(root, rel), join(store, "files", rel), constants.COPYFILE_FICLONE);
    }
  }
  if (snap.git && existsSync(snap.git.file)) copyFileSync(snap.git.file, join(store, "git-index"));
  writeFileSync(join(store, "snap.json"), JSON.stringify(snap));
  return snap;
}
export const loadSnap = (store: string): Snap | null => { try { return JSON.parse(readFileSync(join(store, "snap.json"), "utf8")); } catch { return null; } };

/** In place of how the job left a file: somebody else wrote it last */
const OTHERS = "?";
/** What is different now. only: the files the job's own editing tools named (given when it ran no commands, so that a file the
 *  user saved meanwhile is not taken for the job's). spans: when its tools ran. A file last written outside of them was saved by
 *  somebody else: it is not the job's, and when the job had changed it too, an undo leaves it alone and names it. */
export function changes(snap: Snap, only?: string[], spans?: Span[], touched: string[] = only ?? []): Change[] {
  const now = walk(snap.cwd).files, out: Change[] = [];
  const inProject = (list: string[]) => new Set(list.map((f) => {
    let p = resolve(snap.cwd, f);
    try { p = join(realpathSync(dirname(p)), p.slice(dirname(p).length + 1)); } catch {}
    return (p.startsWith(snap.cwd + sep) ? p.slice(snap.cwd.length + 1) : "").normalize("NFC");
  }));
  const named = only && inProject(only), edited = inProject(touched);
  for (const rel of new Set([...Object.keys(snap.files), ...now])) {
    const a = snap.files[rel] ?? null, b = entry(join(snap.cwd, rel));
    if (same(a, b) || (named && !named.has(rel.normalize("NFC")))) continue;
    // the time of the last change of any kind: a program can't set it back
    const others = !!b && !!spans && !during(lstatSync(join(snap.cwd, rel)).ctimeMs, spans);
    if (others && !edited.has(rel.normalize("NFC"))) continue;
    out.push({ rel, kind: !a ? "created" : !b ? "deleted" : "changed", after: others ? OTHERS : sign(b) });
  }
  return out.sort((x, y) => x.rel.localeCompare(y.rel));
}

/** A folder on the way to the file must be a real folder of the project, not a link that leads out of it. */
function insideProject(root: string, rel: string): boolean {
  let p = dirname(join(root, rel));
  while (!existsSync(p)) p = dirname(p);
  const real = realpathSync(p);
  return real === root || real.startsWith(root + sep);
}

/** Puts back what the job changed. A file that is no longer as the job left it (the user went on working in it) is left
 *  alone and named in `kept`. */
export function restore(store: string, list: Change[]): { restored: string[]; kept: string[]; history: "" | "restored" | "left" } {
  const snap = loadSnap(store);
  if (!snap) return { restored: [], kept: list.map((c) => c.rel), history: "" };
  const restored: string[] = [], kept: string[] = [], had = new Set(snap.dirs);
  // what the job made goes first, so that a file can come back where the job put a folder
  for (const c of [...list].sort((a, b) => Number(b.kind === "created") - Number(a.kind === "created"))) {
    const f = join(snap.cwd, c.rel), before = snap.files[c.rel] ?? null;
    try {
      if (!insideProject(snap.cwd, c.rel)) { kept.push(c.rel); continue; }
      const now = entry(f);
      if (same(now, before)) { restored.push(c.rel); continue; }
      if (sign(now) !== c.after) { kept.push(c.rel); continue; }
      if (now) unlinkSync(f);
      if (before) {
        mkdirSync(dirname(f), { recursive: true });
        if (before.type === "l") symlinkSync(before.mark, f);
        else { copyFileSync(join(store, "files", c.rel), f, constants.COPYFILE_FICLONE); chmodSync(f, before.mode); }
      } else {
        // folders the job made for it, now empty
        for (let d = dirname(c.rel); d !== "." && !had.has(d); d = dirname(d)) { try { rmdirSync(join(snap.cwd, d)); } catch { break; } }
      }
      restored.push(c.rel);
    } catch { kept.push(c.rel); }
  }
  // folders that were there, also the empty ones (a `git stash` takes those away)
  for (const d of snap.dirs) { try { if (!existsSync(join(snap.cwd, d)) && insideProject(snap.cwd, d)) mkdirSync(join(snap.cwd, d), { recursive: true }); } catch {} }
  const past = rewind(store, snap);
  // what the job put in git's list of staged changes, taken out again (only while no new version was saved)
  const g = snap.git && gitMark(snap.cwd);
  if (snap.git && g && g.head === snap.git.head && g.index !== snap.git.index && existsSync(join(store, "git-index")) && !kept.length) {
    try { copyFileSync(join(store, "git-index"), snap.git.file); } catch {}
  }
  return { restored, kept, history: past };
}

export const drop = (store: string) => rmSync(store, { recursive: true, force: true });
/** The text of a file as it was before the job ("" when it was not there or is not text). */
export function before(store: string, rel: string): string {
  try { const t = readFileSync(join(store, "files", rel), "utf8"); return t.includes("\0") ? "" : t; } catch { return ""; }
}
