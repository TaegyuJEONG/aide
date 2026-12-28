// PreToolUse hook (stopguard.ts, 2026-12-09): nobody, main or role, searches the whole Mac or the home folder.
// Once the main ran `find / -name <something>` from its shell; walking / reached ~/Documents and macOS
// showed "“node” would like to access files in your Documents folder" on the user's screen (node = the coworker, the process
// macOS holds responsible for everything under it). The rule was only in the prompt (Aide's common rule "don't search the home folder
// or the whole computer with find, Glob, Grep"); this holds it in code.
// What counts: a recursive walk (find, grep -r, rg, ag, ack, fd, du, tree, ls -R; the Grep and Glob tools) whose root is /, /Users,
// /Volumes, the home folder, ~/Library itself, or a folder macOS guards (Documents, Desktop, Downloads, Pictures, Music, Movies,
// iCloud Drive) or anything inside those. Reading one file (Read, cat) and a walk inside a repo stay allowed.
// Turned down, not forbidden (same day, 2nd version): the message tells the main to ask the user (what for, which folder, read only)
// and, on the user's yes, to run widegrant.mjs allow <folder>: 10 minutes, 5 walks, that folder, that asker. See widegrant.mjs.
// stdin: Claude Code's hook input. Prints a deny decision or nothing. Any error: no decision.
import { startedDirectly } from "./is-main.mjs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { noteAsk, passes, SCRIPT as GRANT_SCRIPT, GRANT_MS, GRANT_USES } from "./widegrant.mjs";

const GUARDED = ["Documents", "Desktop", "Downloads", "Pictures", "Music", "Movies", "Library/Mobile Documents"];

/** is a walk from this folder one that reaches the whole Mac, the home folder, or a folder macOS guards? */
export function isWide(p, home = homedir()) {
  const d = resolve(p).replace(/\/+$/, "") || "/";
  if (["/", "/Users", "/Volumes", "/System/Volumes/Data", "/System/Volumes/Data/Users", home, `${home}/Library`].includes(d)) return true;
  return GUARDED.some((g) => d === `${home}/${g}` || d.startsWith(`${home}/${g}/`));
}

/** a path word as the shell would see it: ~ and $HOME opened, made absolute, cut before the first glob */
export function pathOf(w, cwd, home = homedir()) {
  let s = String(w).replace(/^~(?=\/|$)/, home).replace(/^\$\{?HOME\}?(?=\/|$)/, home);
  const g = s.search(/[*?[{]/);
  if (g >= 0) s = s.slice(0, g).replace(/[^/]*$/, "") || ".";
  return resolve(cwd, s || ".");
}

/** words of a shell fragment, quotes taken off */
function words(s) {
  const out = []; let cur = "", q = "";
  for (const ch of s) {
    if (q) { if (ch === q) q = ""; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (/\s/.test(ch)) { if (cur) out.push(cur), (cur = ""); continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const PREFIX = /^(sudo|exec|nohup|command|env|xargs|time|nice|caffeinate)$/;
const GREPS = /^(grep|egrep|fgrep|ggrep|rg|ag|ack|fd|fdfind)$/;

/** the folder a shell command walks too widely, or "" */
export function wideInShell(command, cwd, home = homedir()) {
  let here = cwd;
  for (const seg of String(command).split(/\$\(|[;&|\n`()]/)) {
    let w = words(seg.trim());
    while (w.length && (/^[A-Za-z_]\w*=/.test(w[0]) || PREFIX.test(w[0]) || (w[0].startsWith("-") && w.length > 1))) w = w.slice(1);
    if (w[0] === "timeout" || w[0] === "gtimeout") w = w.slice(2);
    if (!w.length) continue;
    const verb = basename(w[0]), args = w.slice(1);
    if (verb === "cd") { here = pathOf(args[0] ?? home, here, home); continue; }
    let roots = null;
    if (verb === "find") {
      roots = [];
      for (const a of args) { if (/^[-(!]/.test(a)) break; roots.push(a); }
    } else if (GREPS.test(verb)) {
      const recursive = /^(rg|ag|ack|fd|fdfind)$/.test(verb) || args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || /^--(dereference-)?recursive$/.test(a));
      if (!recursive) continue;
      const given = args.some((a) => /^(-e|-f|--regexp|--file)$/.test(a) || /^--(regexp|file)=/.test(a));
      const plain = args.filter((a) => !a.startsWith("-"));
      roots = given ? plain : plain.slice(1);
    } else if (verb === "du" || verb === "tree" || (verb === "ls" && args.some((a) => /^-[a-zA-Z]*R/.test(a)))) {
      roots = args.filter((a) => !a.startsWith("-"));
    } else continue;
    if (!roots.length) roots = ["."];
    for (const r of roots) { const p = pathOf(r, here, home); if (isWide(p, home)) return p; }
  }
  return "";
}

const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
const say = (p, home) => (p === home ? "~ (the entire home folder)" : p === "/" ? "/ (the entire computer)" : p.replace(home, "~"));

/** a role reaching for the user's yes: the grant files (wide-ok; mem-ok = the asks before remember, memask.mjs), the command that
 *  writes them, or the history the yes is checked against */
export function touchesGrant(tool, ti) {
  const text = String(ti?.command ?? ti?.script ?? "");
  if (tool === "Bash" || /mac_script$/.test(tool)) {
    if (/\/work\/(wide|mem)-ok\b|(wide|mem)-ok\/|widegrant\.mjs["']?\s+allow/.test(text)) return true;
    return /history\.jsonl/.test(text) && /(>|\btee\b|\bsed\s+-i|\bmv\b|\bcp\b|\btruncate\b|open\(|writeFile|appendFile|\bdd\b)/.test(text);
  }
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return /\/work\/(wide|mem)-ok\/|(^|\/)history\.jsonl$/.test(String(ti?.file_path ?? ti?.notebook_path ?? ""));
  return false;
}

/** the decision for one hook input, or null. o: home, dir (grant files), history, now (tests) */
export function decide(input, o = {}) {
  const home = o.home ?? homedir();
  const tool = String(input?.tool_name ?? ""), ti = input?.tool_input ?? {}, cwd = String(input?.cwd ?? process.cwd());
  const who = input?.agent_id ? String(input.agent_id) : "main";
  if (input?.agent_id && touchesGrant(tool, ti)) {
    return deny("Aide: permission for wide folder searches and for saving memories comes only from the user's own words. Roles may not write the permission records, the command for them, or the conversation log files. If you need permission, put the question for the user in your final report and stop.");
  }
  let p = "";
  if (tool === "Bash") p = wideInShell(String(ti.command ?? ""), cwd, home);
  else if (tool === "Grep" || tool === "Glob") {
    const roots = [ti.path ? pathOf(ti.path, cwd, home) : cwd];
    if (tool === "Glob" && /^(\/|~|\$HOME)/.test(String(ti.pattern ?? ""))) roots.push(pathOf(ti.pattern, cwd, home));
    p = roots.find((r) => isWide(r, home)) ?? "";
  }
  if (!p) return null;
  if (passes(p, who, o)) return null; // the user said yes to this folder for this asker (widegrant.mjs)
  noteAsk(p, who, o);
  const shown = say(p, home), min = Math.round(GRANT_MS / 60_000);
  return deny(`Aide: searching through all of ${shown} can make macOS put permission dialogs for folders such as Documents, Desktop and Photos on the user's screen (2026-12-09 find /). You have to ask the user first. `
    + `When you ask, put all of this into one sentence: (1) what you are trying to find (why it is needed), (2) exactly which folder (${shown}) you will scan, (3) that you will only read and change nothing, and that a macOS permission window may appear `
    + `(e.g. "May I read through everything inside ${shown} to find <what you're looking for>? I'll only read, not change anything. Your Mac may show a window asking for access permission."). `
    + (input?.agent_id
      ? `You are a role, so do not ask directly; write this question in your final report and finish (the main agent asks the user and, if they allow it, has you continue). You cannot record the permission yourself. `
      : `If the user says they allow it (only after hearing them say so), record the permission right away with this command: node ${GRANT_SCRIPT} allow ${p} . `)
    + `The permission covers only that folder and only the side that is blocked now, up to ${GRANT_USES} times within ${min} minutes. If you can find it in the repository, ~/.aide, or a folder given by your instructions or a tool, look there without asking.`
    + (input?.agent_id ? "" : ` (If it is a role that was blocked, once the main agent has heard the user's 'yes' and allows that folder with the same command, the role's next attempt will pass.)`));
}

if (startedDirectly(import.meta.url)) {
  try { const d = decide(JSON.parse(readFileSync(0, "utf8") || "{}")); if (d) process.stdout.write(JSON.stringify(d)); } catch {}
}
