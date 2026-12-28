// PreToolUse hook (stopguard.ts writeStopGuard, D84): neither the main nor a role writes the user's words, quoted next to
// who said them, into a code comment, a .md file or a commit message of a repository. The rule is the one auto push uses
// (autopush.mjs quotedLine), so what is refused here is what would have held the push later.
import { startedDirectly } from "./is-main.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { quotedLine } from "./autopush.mjs";

const real = (p) => { try { return realpathSync(p); } catch { const up = dirname(p); return up === p ? p : join(real(up), basename(p)); } };
const under = (p, dir) => p === dir || p.startsWith(dir + sep);

/** A file that can end up in a commit: inside a git work tree, not ignored there, not in Aide's or Claude's own memory. */
function committable(file) {
  const path = real(file);
  if ([process.env.AIDE_HOME || join(homedir(), ".aide"), join(homedir(), ".claude")].some((d) => under(path, real(d)))) return false;
  let dir = dirname(path);
  while (!existsSync(dir)) dir = dirname(dir);
  // exit 1: in a work tree and not ignored. 0: ignored. 128: no repository.
  return spawnSync("git", ["-C", dir, "check-ignore", "-q", path], { timeout: 5_000 }).status === 1;
}

/** Quoted lines `after` has more of than `before` (a line that was there already is not written now). */
function added(file, before, after) {
  const had = new Map();
  for (const l of before.split("\n")) had.set(l, (had.get(l) ?? 0) + 1);
  return after.split("\n").some((l) => {
    if (had.get(l) > 0) { had.set(l, had.get(l) - 1); return false; }
    return quotedLine(file, l);
  });
}

function edited(tool, input, cwd) {
  const name = input.file_path ?? input.notebook_path;
  if (!name) return false;
  const file = resolve(cwd, name);
  let before = "";
  try { before = readFileSync(file, "utf8"); } catch {}
  let after;
  if (tool === "Write") after = input.content ?? "";
  else if (tool === "NotebookEdit") { before = ""; after = input.new_source ?? ""; }
  else {
    after = before;
    for (const e of input.edits ?? [input]) {
      const from = e.old_string ?? "", to = e.new_string ?? "";
      if (!from || !after.includes(from)) after += `\n${to}`;
      else after = e.replace_all ? after.split(from).join(to) : after.replace(from, () => to);
    }
  }
  return added(file, before, after) && committable(file);
}

/** Commit messages (in the command or its -F file) and heredocs written into a file. */
function shell(command, cwd) {
  const commits = /\bgit\b[^;&|\n]*\scommit(?=\s|$)|commit-mine\.mjs/m.test(command);
  if (commits) {
    if (command.replaceAll('\\"', '"').split("\n").some((l) => quotedLine(null, l))) return true;
    for (const m of command.matchAll(/(?:\s-F|\s--file)[ =]+["']?([^\s"';&|]+)/g)) {
      try { if (readFileSync(resolve(cwd, m[1]), "utf8").split("\n").some((l) => quotedLine(null, l))) return true; } catch {}
    }
  }
  const lines = command.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const mark = /<<-?\s*\\?["']?([A-Za-z_]\w*)["']?/.exec(lines[i]);
    if (!mark) continue;
    const target = /(?<![<&\d])>>?\s*["']?([^\s"'<>;&|]+)|\btee\s+(?:-a\s+)?["']?([^\s"'<>;&|]+)/.exec(lines[i]);
    let end = i + 1;
    while (end < lines.length && lines[end].trim() !== mark[1]) end++;
    if (target) {
      const file = resolve(cwd, target[1] ?? target[2]);
      if (lines.slice(i + 1, end).some((l) => quotedLine(file, l)) && committable(file)) return true;
    }
    i = end;
  }
  return false;
}

export function decide(input) {
  const { tool_name: tool, tool_input: args = {}, cwd = process.cwd() } = input;
  const bad = tool === "Bash" ? shell(String(args.command ?? ""), cwd) : edited(tool, args, cwd);
  if (!bad) return null;
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason:
    "Lines that quote the user's words are not written in code comments, .md files or commit messages (what was said in conversation would stay in the GitHub history). Remove the quotation marks and the verbatim sentence, explain in your own words what was decided, and send it again." } };
}

if (startedDirectly(import.meta.url)) {
  try {
    const out = decide(JSON.parse(readFileSync(0, "utf8")));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {} // a hook that cannot read its input lets the call through; the push check still stands
}
