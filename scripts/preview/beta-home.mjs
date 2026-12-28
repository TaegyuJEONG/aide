// The beta's own folder (default ~/.aide-beta): Aide's memory and Command Center data of `run.mts --real`. It is emptied on every
// fresh start, so what may be emptied is checked here, hard: only a folder this program made (a marker file inside names it),
// never the home folder, ~/.aide, anything around them, or a link to somewhere else.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

export const MARK = ".aide-beta-home";
const USUAL = ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures", "Public", "Applications"];

/** The folder with every link in it followed, also when its last parts are not there yet, in the disk's own letter case */
function real(path) {
  let at = resolve(path);
  const rest = [];
  while (!existsSync(at) && dirname(at) !== at) { rest.unshift(basename(at)); at = dirname(at); }
  return join(realpathSync.native(at), ...rest);
}
const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
const same = (a, b) => { try { const x = statSync(a), y = statSync(b); return x.ino === y.ino && x.dev === y.dev; } catch { return false; } };

/** Why this folder must not be the beta's folder, or "" */
export function refusal(dir, { home = homedir() } = {}) {
  if (!dir || !String(dir).trim()) return "No folder was given.";
  const at = resolve(dir);
  try { if (lstatSync(at).isSymbolicLink()) return "That folder is a link to somewhere else."; } catch {}
  const t = real(at), low = t.toLowerCase(), h = real(home);
  if (inside(h.toLowerCase(), low)) return "That is your home folder, or one that holds it.";
  // the folders every home has, also while they are empty
  for (const n of USUAL) if (low === join(h, n).toLowerCase() || same(t, join(h, n))) return `That is your ${n} folder. The beta needs a folder of its own.`;
  // the everyday Aide's memory and code, and Claude Code's own folder: never these, nothing in them, nothing around them
  for (const own of [".aide", "aide", ".claude"].map((n) => join(h, n))) {
    const o = real(own).toLowerCase();
    if (inside(low, o) || inside(o, low) || inside(low, own.toLowerCase()) || same(t, own)) return "That folder belongs to your everyday Aide or to Claude Code.";
  }
  if (!existsSync(t)) return "";
  if (!statSync(t).isDirectory()) return "That is a file, not a folder.";
  if (!readdirSync(t).length) return "";
  try {
    const m = join(t, MARK);
    if (lstatSync(m).isFile() && JSON.parse(readFileSync(m, "utf8")).folder.toLowerCase() === low) return "";
  } catch {}
  return "That folder has files in it that the beta did not make.";
}

/** What the beta's folder still holds for the user: "change" (a change of their project waits for Keep or Undo, and the only
 *  copy to undo it from is in this folder), "job" (one was running), or "". Then a start goes on there and empties nothing. */
export function waiting(dir) {
  const read = (...p) => { try { return JSON.parse(readFileSync(join(dir, ...p), "utf8")); } catch { return null; } };
  if (!existsSync(join(dir, MARK))) return "";
  const phase = read("aide", "me", "first-job.json")?.phase;
  if (phase === "look") return "change";
  if (["working", "making", "reading", "finding", "opening", "filling"].includes(phase)) return "job";
  return read("held.json")?.why ?? ""; // closing the window stopped a job: still to be shown
}

/** Who holds the lock: { pid, port } of a start that still runs, or {} */
export function lockAt(file) {
  try {
    const at = JSON.parse(readFileSync(file, "utf8"));
    // the number may belong to another program by now
    const what = spawnSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(Number(at.pid) || 0)], { encoding: "utf8" }).stdout ?? "";
    return what.includes("run.mts") ? at : {};
  } catch { return {}; }
}
/** One start at a time: the file's name when this program has it now, "" when another start does */
export function hold(file) {
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(file, JSON.stringify({ pid: process.pid }), { flag: "wx", mode: 0o600 }); return file; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    // being written this very moment: not yet readable, but not left over either
    try { if (!lockAt(file).pid && Date.now() - statSync(file).mtimeMs > 1000) rmSync(file, { force: true }); else return ""; } catch {}
  }
  return "";
}
export function letGo(file) {
  try { if (file && JSON.parse(readFileSync(file, "utf8")).pid === process.pid) rmSync(file, { force: true }); } catch {}
}

/** The beta's folder, ready to use. Emptied, unless keep. Throws rather than touch anything that is not its own. */
export function prepare(dir, { keep = false, home = homedir() } = {}) {
  const why = refusal(dir, { home });
  if (why) throw new Error(`${why} Nothing was changed: ${resolve(dir || ".")}`);
  const t = real(dir);
  // emptied one thing at a time, the marker last: a start cut off halfway can still be cleared next time
  if (!keep && existsSync(t)) for (const n of readdirSync(t).filter((n) => n !== MARK)) rmSync(join(t, n), { recursive: true, force: true, maxRetries: 8, retryDelay: 60 });
  mkdirSync(t, { recursive: true, mode: 0o700 });
  writeFileSync(join(t, MARK), JSON.stringify({ folder: t, note: "Made by the Aide beta. It is emptied at every fresh start." }, null, 1) + "\n");
  return t;
}
