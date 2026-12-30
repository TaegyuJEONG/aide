// The user's switch per Claude Code folder (first-version spec 8.5-8.6), set on Command Center's welcome page
// (command-center cc/firstrun.py writes <Aide home>/me/claude-projects.json). Every folder Claude Code worked in is on
// unless the user turned it off. Off: Aide never reads that folder's chats or memory and never links memory to it.
// This is the one reader on Aide's side; read_session (src/v2/context.ts) asks it before it opens a chat.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { meDir } from "./aide-paths.js";

export type SharedProject = { slug: string; slugs?: string[]; cwd: string; name: string; on: boolean };

export const switchesFile = () => join(meDir(), "claude-projects.json");

/** Every folder the user set on the welcome page (folders never listed are on). */
export function switches(): SharedProject[] {
  try {
    const d = JSON.parse(readFileSync(switchesFile(), "utf8"));
    return Array.isArray(d?.projects) ? d.projects.filter((p: any) => p && typeof p.cwd === "string") : [];
  } catch { return []; }
}

/** ~/.claude/projects folder names the user switched off. */
export function offSlugs(): Set<string> {
  const out = new Set<string>();
  for (const p of switches()) if (p.on === false) for (const s of p.slugs?.length ? p.slugs : [p.slug]) if (s) out.add(s);
  return out;
}

/** The folders the user keeps on, by name and path: what Aide may read for "where were we?" and "continue". */
export const onProjects = () => switches().filter((p) => p.on !== false);

/** Is this path (a chat file or folder under ~/.claude/projects, or a project folder) in a project switched off? */
export function isOff(path: string): boolean {
  const off = offSlugs();
  if (!off.size) return false;
  const f = resolve(String(path).replace(/^~(?=\/)/, homedir()));
  const root = join(homedir(), ".claude", "projects") + "/";
  if (f.startsWith(root)) return off.has(f.slice(root.length).split("/")[0]);
  const offCwds = switches().filter((p) => p.on === false).map((p) => resolve(p.cwd));
  return offCwds.some((c) => f === c || f.startsWith(c + "/"));
}

/** The first n lines of a file, read in small pieces: a long chat is not read whole just to learn its folder. */
function* firstLines(file: string, n: number): Generator<string> {
  const fd = openSync(file, "r"), buf = Buffer.alloc(65536), dec = new StringDecoder("utf8");
  try {
    let rest = "", got = 0;
    for (;;) {
      const len = readSync(fd, buf, 0, buf.length, null);
      const parts = (rest + (len ? dec.write(buf.subarray(0, len)) : dec.end())).split("\n");
      rest = len ? parts.pop()! : "";
      for (const l of parts) { yield l; if (++got >= n) return; }
      if (!len) return;
    }
  } finally { closeSync(fd); }
}

/** The project a chat's folder belongs to: its Git repository (a worktree counts as the repository it came from), so
 *  subfolders and worktrees are not projects of their own. Outside a repository, and when the home folder is one: the
 *  folder. The same rule as command-center cc/firstrun.py `_project`. */
function projectOf(cwd: string): string {
  for (let d = cwd; d !== homedir() && d !== dirname(d); d = dirname(d)) {
    const g = join(d, ".git");
    try {
      if (statSync(g).isDirectory()) return d;
      const to = readFileSync(g, "utf8").split("gitdir:")[1]?.trim() ?? "", at = to.indexOf("/.git/worktrees/");
      return at >= 0 ? to.slice(0, at) : d;
    } catch {}
  }
  return cwd;
}

/** Every folder Claude Code worked in on this Mac, most recently used first, read from ~/.claude/projects the way the
 *  welcome page does (command-center cc/firstrun.py `_found`): the real folder is the cwd a chat records. Aide's own home,
 *  throwaway folders and folders no longer on the Mac are left out. The switches file is written only once a switch is
 *  flipped, so a user who kept everything on has no file: this list is what "on" means then. skip: chat folders not opened. */
export function found(aideHome?: string, skip = new Set<string>()): { slugs: string[]; cwd: string; name: string; last: number; latest: string }[] {
  const root = join(homedir(), ".claude", "projects");
  const by = new Map<string, { slugs: string[]; last: number; latest: string }>();
  let dirs: string[] = [];
  try { dirs = readdirSync(root); } catch { return []; }
  const own = [aideHome, join(homedir(), ".aide")].filter(Boolean).map((p) => resolve(p!));
  for (const d of dirs) {
    if (skip.has(d)) continue; // switched off: its chats are not opened, not even to see which folder they are about
    let chats: { f: string; t: number }[] = [];
    try { chats = readdirSync(join(root, d)).filter((f) => f.endsWith(".jsonl")).map((f) => ({ f, t: statSync(join(root, d, f)).mtimeMs })); } catch { continue; }
    if (!chats.length) continue;
    chats.sort((a, b) => b.t - a.t);
    let cwd = "";
    for (const c of chats.slice(0, 3)) {
      try {
        for (const l of firstLines(join(root, d, c.f), 60)) {
          if (!l.includes('"cwd"')) continue;
          try { cwd = JSON.parse(l)?.cwd ?? ""; } catch {}
          if (cwd) break;
        }
      } catch {}
      if (cwd) break;
    }
    if (!cwd) continue;
    if (own.some((o) => resolve(cwd) === o || resolve(cwd).startsWith(o + "/"))) continue;
    cwd = projectOf(cwd);
    const p = resolve(cwd);
    if (own.some((o) => p === o || p.startsWith(o + "/"))) continue;
    if (p.startsWith(homedir() + "/") && p.slice(homedir().length).includes("/.")) continue; // a tool's hidden work folder
    try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
    if (!p.startsWith(homedir() + "/") && /^\/(private\/)?(var|tmp)(\/|$)/.test(p)) continue;
    if (p.includes("/Claude/scratch-workspaces/")) continue; // a Claude app session with "No folder": not a project
    const row = by.get(cwd) ?? { slugs: [], last: 0, latest: "" };
    row.slugs.push(d);
    if (chats[0].t > row.last) { row.last = chats[0].t; row.latest = join(root, d, chats[0].f); }
    by.set(cwd, row);
  }
  return [...by].map(([cwd, r]) => ({ cwd, slugs: r.slugs.sort(), name: projectName(cwd), last: r.last, latest: r.latest })).sort((a, b) => b.last - a.last);
}

/** The folders Aide may work in, most recently used first: found on this Mac and not switched off. */
export function onFolders(aideHome?: string) {
  const off = offSlugs();
  return found(aideHome, off).filter((p) => !p.slugs.some((s) => off.has(s)) && !isOff(p.cwd));
}

// kept for callers that name a folder by its last part (the card and spoken lines say the folder's name)
export const projectName = (cwd: string) => (cwd === homedir() ? "Home folder" : basename(cwd) || basename(dirname(cwd)));
