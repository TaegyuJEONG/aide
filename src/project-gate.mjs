// PreToolUse hook for the user's own projects (src/user-projects.ts, src/project-work.ts). Two uses, one file:
//   worker: a worker's own Claude Code process (argv: "worker" and its settings in base64). It turns down everything the worker
//           was not given. A read-only worker has no tool that writes (no Bash either: it is not in its tool list, and it is
//           turned down here too). A worker that changes files runs Bash only inside Claude Code's sandbox (no network, writes
//           in the project folder only), and its file tools stay in the project folder. Any error here: turned down.
//   main:   Aide's main session and its helpers (argv: "main", from cc/stopguard.ts). They have no sandbox, so they do not
//           change the user's projects: that work goes to a worker (the project_work tool). A folder switched off is not read.
// The rules are decideWorker() and decideMain(); scripts/test-own-projects.mts tests them.
import { decide as firstRunGate } from "./first-run-gate.mjs";
import { startedDirectly } from "./cc/is-main.mjs";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
const AIDE_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const homeOf = (h) => resolve(h || process.env.AIDE_HOME || join(homedir(), ".aide"));

/** the real place of a path, also when its last parts do not exist yet; lower case, as the Mac's disk compares names */
export function real(p) {
  let head = resolve(p), tail = "";
  for (;;) {
    try { return join(realpathSync(head), tail).normalize("NFC").toLowerCase(); } catch {}
    const up = dirname(head);
    if (up === head) return resolve(p).normalize("NFC").toLowerCase();
    tail = join(basename(head), tail); head = up;
  }
}
const inside = (p, d) => p === d || p.startsWith(d.endsWith("/") ? d : d + "/");
const tilde = (s) => String(s).replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir());

/** Every place of the projects that are switched off now: the folder, and Claude Code's chats and memory of it. Read fresh each
 *  time, so a switch flipped while a worker or the main is open counts at once. */
export function offPlaces(home) {
  const rows = readJson(join(homeOf(home), "me", "claude-projects.json"), {})?.projects;
  const out = [];
  for (const p of Array.isArray(rows) ? rows : []) if (p?.on === false && typeof p.cwd === "string") {
    out.push(p.cwd, ...[...(p.slugs ?? []), p.slug, p.cwd.replace(/[^A-Za-z0-9]/g, "-")].filter(Boolean).map((s) => join(homedir(), ".claude", "projects", s)));
  }
  return [...new Set(out)];
}

/** the part of a glob before its first wildcard, as a folder */
const globRoot = (g) => { const i = g.search(/[*?[{]/); return i < 0 ? g : g.slice(0, g.lastIndexOf("/", i) + 1) || "."; };
/** where a file tool would look: [path, does it go into the folders below] */
function placesOf(tool, ti, cwd) {
  const at = (p) => resolve(cwd, tilde(p));
  if (/^(Grep|Glob|LS)$/.test(tool)) {
    const base = at(ti.path ?? "."), out = [[base, true]];
    if (tool === "Glob" && ti.pattern) { const g = tilde(ti.pattern); out.push([resolve(base, globRoot(g)), true]); if (/^[/]/.test(g)) out.shift(); }
    return out;
  }
  const f = ti.file_path ?? ti.notebook_path ?? ti.path;
  return f ? [[at(f), false]] : [];
}
const OFF = "Aide: that project is switched off in Command Center, so it is not opened. Do not try another way; say it is switched off.";

// ---------------------------------------------------------------- a worker

const READS = new Set(["Read", "Glob", "Grep"]), WEB = new Set(["WebSearch", "WebFetch"]);
const WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const SECRET = /(^|\/)(\.env(\.[^/]*)?|\.npmrc|\.netrc|credentials[^/]*|id_(rsa|ed25519)[^/]*|[^/]*\.(pem|p12|key|keychain))$/i;
/** An address only read: a public page, with no room to carry the project's contents out in it */
export function plainAddress(u) {
  let a; try { a = new URL(String(u)); } catch { return false; }
  return /^https?:$/.test(a.protocol) && !a.username && !a.password && /\.[a-z]{2,}$/i.test(a.hostname) && !/(^|\.)(local|internal|localhost)$/i.test(a.hostname)
    && (a.search + a.hash).length <= 100 && a.href.length <= 300;
}

/** cfg: { cwd, access: "read" | "change", web, extra: folders it may also read, home }. null: allowed (the sandbox still
 *  holds), else why not. */
export function decideWorker(input, cfg) {
  const tool = String(input?.tool_name ?? ""), ti = input?.tool_input ?? {}, change = cfg.access === "change";
  if (tool === "TodoWrite") return null;
  const allowed = READS.has(tool) || (cfg.web && !change && WEB.has(tool)) || (change && (WRITES.has(tool) || tool === "Bash"));
  if (!allowed) return change ? firstRunGate(input) ?? "Aide: this worker does not have that tool. Do it with the project's files, or leave it and say so."
    : "Aide: this worker only reads. It changes nothing and runs no commands. Say in your answer what should be changed; the Builder does it.";
  if (tool === "WebSearch") return String(ti.query ?? "").length > 200 ? "Aide: search with a few words, not with the project's contents." : null;
  if (tool === "WebFetch") return plainAddress(ti.url) ? null : "Aide: only plain public web pages are read (a short address, nothing of the project in it).";
  const cwd = String(input?.cwd ?? cfg.cwd), off = offPlaces(cfg.home).map(real);
  if (tool === "Bash") {
    if (touches(String(ti.command ?? ""), cwd, off, true)) return OFF;
    return firstRunGate(input);
  }
  const roots = [cfg.cwd, ...(WRITES.has(tool) ? [] : cfg.extra ?? [])].map(real);
  const at = placesOf(tool, ti, cwd);
  if (!at.length) return "Aide: name the file.";
  for (const [p, deep] of at) {
    const r = real(p);
    if (off.some((o) => inside(r, o))) return OFF;
    if (!roots.some((d) => inside(r, d))) return "Aide: this worker stays in its own project folder. Leave that file, and say so if it is needed.";
    if (deep && off.some((o) => inside(o, r))) return "Aide: a switched-off project is inside that folder. Search in a narrower folder.";
    if (WRITES.has(tool) && /(^|\/)\.git(\/|$)/.test(r.slice(real(cfg.cwd).length))) return "Aide: the version history's own files are not written directly.";
    if (cfg.web && SECRET.test(r)) return "Aide: a worker that reads the web does not open keys and passwords.";
  }
  return null;
}

// ---------------------------------------------------------------- the main and its helpers

/** commands that go through every folder below the one they are given */
const DEEP = /(^|[;&|(\s])(find|rg|ag|tree|du|tar|zip|rsync|ditto|fd|mdfind|grep\s+(-\w+\s+)*-\w*[rR]|ls\s+(-\w+\s+)*-\w*R|cp\s+(-\w+\s+)*-\w*[rRa]|git\s+grep)(?![\w-])/;
/** Does this command or script reach into one of these folders? It is read as words, with `cd` followed: a folder's full path
 *  anywhere in the text counts too (a script in another language names it that way). */
export function touches(text, cwd, dirs, deep = false) {
  if (!dirs.length) return false;
  const H = homedir(), flat = String(text).replace(/\\(.)/g, "$1").replace(/["'`]/g, "").replace(/\$\{?HOME\}?(?=\/|\s|$)/g, H).replace(/(^|[\s=:(])~(?=\/|\s|$)/g, `$1${H}`).normalize("NFC");
  const low = flat.toLowerCase();
  const names = dirs.flatMap((d) => [d, d.replace(/^\/private(?=\/)/, "")]);
  if (names.some((d) => { for (let i = low.indexOf(d); i >= 0; i = low.indexOf(d, i + 1)) if (!/[\w-]/.test(low[i + d.length] ?? "")) return true; return false; })) return true;
  let here = resolve(cwd);
  if (dirs.some((d) => inside(real(here), d))) return true;
  const walks = deep && DEEP.test(flat);
  for (const part of flat.split(/[;&|\n()]+/)) {
    const w = part.trim().split(/[\s=<>,]+/).filter(Boolean);
    for (let i = 0; i < w.length; i++) {
      if (/^-[A-Za-z]$|^--/.test(w[i])) continue;
      const p = resolve(here, globRoot(tilde(w[i]))), r = real(p);
      if (dirs.some((d) => inside(r, d))) return true;
      if (deep && (walks || globRoot(w[i]) !== w[i]) && (/[/.~*]/.test(w[i]) || existsSync(p)) && dirs.some((d) => inside(d, r))) return true;
    }
    const c = w[0] === "cd" || w[0] === "pushd" ? w[1] ?? H : "";
    if (c) here = resolve(here, tilde(c));
    if (walks && dirs.some((d) => inside(d, real(here)))) return true;
  }
  return false;
}
/** only looks: every command is one that reads, and nothing is written to a file */
const LOOKS = /^\s*(?:cd|pwd|ls|cat|head|tail|wc|file|stat|grep|rg|sort|uniq|cut|echo|git(?:\s+-C\s+\S+)?\s+(?:log|status|diff|show|branch\s+--show-current|remote\s+-v))(?:\s|$)/;
const onlyLooks = (t) => !/>|\$\(|`|--output|--ext-diff|--pre\b/.test(t.replace(/2>\s*(\/dev\/null|&1)/g, "")) && t.split(/&&|\|\||[;|\n]/).filter((x) => x.trim()).every((x) => LOOKS.test(x));

/** The folders and agents of the user's own projects: AIDE_HOME/work/project-guard.json (written by src/project-work.ts) */
export const guardFile = (home) => join(homeOf(home), "work", "project-guard.json");

export function decideMain(input, home) {
  const tool = String(input?.tool_name ?? ""), ti = input?.tool_input ?? {}, cwd = String(input?.cwd ?? process.cwd());
  const g = readJson(guardFile(home), {}), off = offPlaces(home).map(real);
  const own = (g.folders ?? []).filter((f) => !inside(AIDE_ROOT, resolve(f)) && !inside(homeOf(home), resolve(f))).map(real);
  const send = "Aide: work in the user's own projects is done with the project_work tool (it picks the project and the worker, and nothing leaves the Mac without the user's yes). Call project_work instead; do not try another way.";
  if (tool === "Agent" || tool === "Task") return (g.agents ?? []).includes(String(ti.subagent_type ?? "")) ? send : null;
  const text = String(ti.command ?? ti.script ?? "");
  if (text) {
    if (touches(text, cwd, off, true)) return OFF;
    return touches(text, cwd, own) && !(ti.command && onlyLooks(text)) ? send : null;
  }
  for (const [p, deep] of placesOf(tool, ti, cwd)) {
    const r = real(p);
    if (off.some((o) => inside(r, o) || (deep && inside(o, r)))) return OFF;
    if (WRITES.has(tool) && own.some((o) => inside(r, o))) return send;
  }
  return null;
}

if (startedDirectly(import.meta.url)) {
  const worker = process.argv[2] === "worker";
  let why = null;
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    why = worker ? decideWorker(input, JSON.parse(Buffer.from(process.argv[3], "base64").toString("utf8"))) : decideMain(input);
  } catch (e) { if (worker) why = `Aide: the check of this step did not work (${String(e?.message ?? e).slice(0, 80)}), so it is not done.`; }
  if (why) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } }));
}
