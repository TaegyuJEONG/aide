// PreToolUse hook (stopguard.ts): a role never turns Aide off, restarts it, or replaces Aide.app; the main restarts only through
// mcp__aide__restart (src/restart.ts), and while that drains, every role's next tool call is turned down (decideDrain, --drain).
// Once a Haiku Coder told "no restarts" ran `launchctl kickstart -k gui/$(id -u)/tech.talktoaide.aide.coworker` and four
// roles died with Aide. A prompt did not hold it; this does. Only inside a subagent (agent_id in the hook input): the main's
// restart (asked of the user first) and the user's own Claude Code sessions (they never load Aide's plugins) are left alone.
// stdin: Claude Code's hook input (tool_name, tool_input.command / .script, cwd, agent_id). Prints a deny decision or nothing.
// check() is the whole rule, tested with a fake process list (scripts/test-stopguard.mts). Any error: no decision.
import { startedDirectly } from "./is-main.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decide as sideDoor } from "./sidedoor.mjs";
import { wrap } from "./detach.mjs";
import { gate, progress } from "./steps.mjs";
import { decide as wideSearch } from "./widesearch.mjs";
import { criteriaGate, pushGate } from "./verify.mjs";
import { sendGate } from "./sendgate.mjs";

/** words that name Aide in a command line */
const AIDE_ID = /talktoaide\.aide|aide\.coworker|coworker\.ts|Aide\.app|MacOS\/Aide\b|\bcoworker\b/i;
/** Aide's processes besides this hook's ancestors: the box app (and the mains it runs) and any coworker */
const PROTECTED_CMD = /Aide\.app\/Contents\/MacOS\/Aide\b|src\/coworker\.ts/;

/** the processes Aide is made of, as this hook sees them: its own ancestors (claude main → node coworker → tsx → npm) and every
 *  Aide.app / coworker process. ps rows: {pid, ppid, pgid, command}. */
export function protectedSet(ps, self) {
  const by = new Map(ps.map((p) => [p.pid, p]));
  const out = new Map();
  for (let p = by.get(self)?.ppid, n = 0; p && p > 1 && n < 64; p = by.get(p)?.ppid, n++) if (by.get(p)) out.set(p, by.get(p));
  for (const p of ps) if (PROTECTED_CMD.test(p.command)) out.set(p.pid, p);
  return [...out.values()];
}

/** words of a shell fragment, quotes taken off */
function words(s) {
  const out = []; let cur = "", q = "";
  for (const ch of s) {
    if (q) { if (ch === q) q = ""; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (/[\s,\[\]]/.test(ch)) { if (cur) out.push(cur), (cur = ""); continue; } // , [ ]: a program's argument list (["pkill","-f","x"])
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// a command in command position: the start, after ; & | ( { ` $( a newline, or a quote that opens a string a program runs
// (python's os.system("pkill …"), JXA's doShellScript("launchctl …")); sudo / exec / nohup / env / xargs / timeout N before it
const AT = String.raw`(?:^|[;&|({\x60\n]|\$\(|["'])\s*(?:(?:sudo|exec|nohup|command|env|xargs|time|caffeinate)\s+(?:-\S+\s+)*|timeout\s+\S+\s+)*`;
const VERB = new RegExp(`${AT}(pkill|killall|kill|pgrep|launchctl|open|shutdown|reboot|halt|rm|mv|cp|ditto|rsync|npx|tsx|node|npm)(?![\\w.-])([^;&|\\n\\x60)]*)`, "g");
const KILLERS = new Set(["pkill", "killall", "kill"]);

/** does this pgrep / pkill / killall pattern pick one of these processes? (-f: the whole command line; otherwise the name) */
function picks(pattern, procs, full, icase) {
  let rx; try { rx = new RegExp(pattern, icase ? "i" : ""); } catch { rx = null; }
  return procs.some((p) => {
    const hay = full ? p.command : (p.command.split(/\s-/)[0].trim().split("/").pop() ?? "");
    return rx ? rx.test(hay) : hay.includes(pattern);
  });
}

const VALUE_FLAGS = { pkill: /^-[gGPtuUFsLJ]$/, pgrep: /^-[gGPtuUFsLJ]$/, killall: /^-[utc]$/ };

/** why this text must not run in a role, or "" */
export function check(text, procs) {
  const pids = new Set(procs.map((p) => p.pid)), pgids = new Set(procs.map((p) => p.pgid).filter(Boolean));
  // a quoted word alone ("kill" as grep's pattern) is not a command: a string a program runs has arguments after the verb
  // (os.system("pkill -f x")) or is the first of a list (["pkill", "-f", "x"])
  // and a verb glued to something else (kill( in a grep pattern) is not one either
  const found = [...text.matchAll(VERB)].filter((m) => /^["']/.test(m[0]) ? /^(\s+\S|["']\s*,)/.test(m[2]) : /^(\s|$)/.test(m[2]));
  const hasKill = found.some((m) => KILLERS.has(m[1]));
  for (const m of found) {
    const verb = m[1], rest = m[2], args = words(rest);
    if (verb === "launchctl") {
      const sub = args[0] ?? "";
      if (!/^(kickstart|kill|stop|bootout|unload|remove|disable|reboot)$/.test(sub)) continue;
      if (sub === "reboot") return "launchctl reboot";
      const target = args.slice(1).filter((a) => !a.startsWith("-"));
      if (/aide/i.test(args.slice(1).join(" "))) return `launchctl ${sub} on Aide`;
      if (sub === "bootout" && target.length && target.every((a) => /^(gui|user|system|login)(\/[^/]*)?$/.test(a))) return "launchctl bootout of a whole domain";
      if (target.some((a) => /\$/.test(a.split("/").pop() ?? "")) && /talktoaide\.aide|aide\.coworker/i.test(text)) return `launchctl ${sub} on Aide`;
      continue;
    }
    if (verb === "pkill" || verb === "killall" || (verb === "pgrep" && hasKill)) {
      const flags = args.filter((a) => /^-[a-zA-Z]+$/.test(a)).join("");
      const full = verb !== "killall" && /f/.test(flags), icase = /i/.test(flags) || verb === "killall";
      const pats = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (VALUE_FLAGS[verb]?.test(a)) {
          const v = args[++i] ?? "";
          if (/^-[Pgs]$/.test(a) && (/\$/.test(v) || pids.has(+v) || pgids.has(+v))) return `${verb} ${a} ${v}: Aide's processes`;
          if (a === "-c") pats.push(v);
          continue;
        }
        if (a.startsWith("-") || a.startsWith("$")) continue;
        pats.push(a);
      }
      const asRegex = verb !== "killall" || /m/.test(flags);
      for (const p of pats) if (p && picks(asRegex ? p : `^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, procs, full, icase))
        return `${verb} "${p}" also matches Aide's own processes`;
      continue;
    }
    if (verb === "kill") {
      let i = 0;
      if (/^-(s|n)$/.test(args[0] ?? "")) i = 2; // -s SIGNAL / -n NUMBER
      else if (/^-([A-Z]+|\d+)$/.test(args[0] ?? "") && args.length > 1) i = 1; // the signal: kill -9 <pid>, kill -TERM <pid>
      for (const a of args.slice(i)) {
        if (a === "-1") return "kill -1 (every process of the user)";
        if (/PPID/.test(a)) return "kill of the parent process (Aide's main)";
        const n = /^(-?)(\d+)$/.exec(a);
        if (n && (n[1] ? pgids.has(+n[2]) : pids.has(+n[2]))) return `kill ${a}: an Aide process`;
      }
      continue;
    }
    // another box app; an Aide.app that only runs Claude Code (--args --claude, src/claude.ts claudeViaAide) is not one
    if (verb === "open" && /Aide\.app|-a\s+["']?Aide\b|-b\s+\S*talktoaide\.aide/i.test(rest) && !/--args\s+--claude\b/.test(rest)) return "opens another Aide";
    if (/^(shutdown|reboot|halt)$/.test(verb)) return verb;
    if (/^(rm|mv|cp|ditto|rsync)$/.test(verb) && /Applications\/Aide\.app/.test(rest)) return `${verb} over the installed Aide.app`;
    if (/^(npx|tsx|node|npm)$/.test(verb) && /coworker\.ts/.test(rest)) return "starts another Aide";
  }
  // launchctl in a program's argument list or string: ["launchctl","kickstart","-k","gui/501/tech.talktoaide.aide.coworker"]
  if (/launchctl\W{1,6}(kickstart|bootout|kill|stop|unload|remove|disable)\b/.test(text) && /talktoaide\.aide|aide\.coworker/i.test(text)) return "launchctl on Aide";
  if (/(?:^|[;&|(\n]\s*|\b(?:sh|bash|zsh|source)\s+)(?:\S*\/)?build-app\.sh\b/.test(text)) return "build-app.sh replaces the installed Aide.app";
  // the restart API behind Command Center's "restart" button is the user's own press, not a command's (2026-12-10)
  if (/\/api\/(aide\/)?restart(?![\w/-])/.test(text) && /\b(curl|wget|fetch|requests|urllib|http\.client|XMLHttpRequest|doShellScript)\b/i.test(text)) return "calls Aide's restart API";
  // AppleScript / JXA (osascript, mac_script): quitting Aide, or the Mac
  if (/\bquit\b|\.quit\s*\(/i.test(text) && /(application|app|Application\s*\()\s*["']Aide["']/i.test(text)) return "quits Aide.app";
  if (/System Events/i.test(text) && /\b(restart|shut\s*down|log\s*out)\b/i.test(text)) return "restarts or shuts down the Mac";
  // a kill and a word naming Aide in one command (ps | grep coworker | awk '{print $1}' | xargs kill …)
  if (hasKill && AIDE_ID.test(text)) return "a kill command that names Aide";
  return "";
}

/** the script files a command runs (sh x.sh, python3 x.py, ./x): their text is checked too, so writing the command into a file
 *  and running it is the same as running it. Files only read (cat, grep) are not. */
export function scriptsIn(command, cwd, o = {}) {
  const home = process.env.HOME ?? "~", tilde = (s) => s.replace(/^~(?=\/|$)/, home);
  const dirs = [cwd, ...[...command.matchAll(/\bcd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g)].map((m) => resolve(cwd, tilde(m[1].replace(/^["']|["']$/g, ""))))];
  const runs = [
    ...command.matchAll(/\b(?:sh|bash|zsh|source|python3?|node|tsx|perl|ruby|osascript)\s+(?:-\S+\s+)*("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g),
    ...command.matchAll(/(?:^|[;&|(\n])\s*((?:\.{1,2}|~)?\/[^\s;&|<>()]+)/g),
  ].map((m) => m[1].replace(/^["']|["']$/g, ""));
  const out = [];
  for (const w of runs) {
    for (const d of dirs) {
      const f = resolve(d, tilde(w));
      try { const st = statSync(f); if (st.isFile() && st.size < 256 * 1024) { const t = readFileSync(f, "utf8"); if (!t.includes("\0")) out.push(o.paths ? { path: f, text: t } : t); break; } } catch {}
    }
  }
  return out;
}

function ps() {
  return String(execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,command="], { maxBuffer: 16 * 1024 * 1024, timeout: 5000 })).split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], pgid: +m[3], command: m[4] }));
}

// ── restarts (2026-12-07, src/restart.ts) ───────────────────────────────────────────────────────────────────────────
// The main restarts Aide only through mcp__aide__restart: there the roles are drained, the speech is waited for, and the cut
// roles are picked up after. Its own commands ("sleep 30; pkill …; kickstart" cut a report mid-sentence) are turned
// to that tool, once the running coworker takes it (api.json; an older Aide still restarts the old way).
// While a restart drains (drain.json), every role's next tool call is turned down with "write what is left and end".
const RESTART_DIR = () => join(process.env.AIDE_HOME || join(homedir(), ".aide"), "work", "restart");
/** is this pid a coworker that is running now? */
function coworkerAlive(pid) {
  try { return /coworker/.test(String(execFileSync("ps", ["-o", "command=", "-p", String(pid)], { timeout: 3000 }))); } catch { return false; }
}
/** the file's JSON when it is there and the coworker that wrote it still runs (a file left by an Aide before is nothing) */
export function liveFile(name, o = {}) {
  try {
    const j = JSON.parse(readFileSync(join(o.dir ?? RESTART_DIR(), name), "utf8"));
    return j?.pid && (o.alive ?? coworkerAlive)(j.pid) ? j : null;
  } catch { return null; }
}
const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });

/** a role while Aide drains for a restart: every tool call is turned down until it ends */
export function decideDrain(input, o = {}) {
  if (!input?.agent_id) return null;
  const d = liveFile("drain.json", o);
  if (!d) return null;
  // a role whose step ends soon (src/restart.ts judge) works on until that step is written as ended
  const step = d.wait?.[input.agent_id];
  if (step && progress(resolve(o.dir ?? RESTART_DIR(), "..", ".."), String(input.agent_id))?.n === step) return null;
  return deny("Aide: Aide is about to restart (this is the wrap-up time set by the code, so you can't use any more tools). Don't try another way; finish now. "
    + "Write the first sentence of your end report as \"This is as far as I got before the restart.\", then list by number what you did and the steps that remain. Under §자세히 (details), write the files you changed, "
    + "anything left half done, and the commands to run next. After the restart, this report is read and the work continues from the remaining steps.");
}

/** the decision for one hook input, or null (procs: Aide's processes; o.dir / o.alive: the restart files, given in tests) */
export function decide(input, procs, o = {}) {
  const tool = String(input?.tool_name ?? "");
  if (/(^|__)restart$/.test(tool)) {
    return input?.agent_id ? deny("Aide: a role does not restart Aide. Finish without it and say \"It needs a restart to take effect\" in your end report; the main restarts.") : null;
  }
  const ti = input?.tool_input ?? {};
  const text = String(ti.command ?? ti.script ?? "");
  if (!text) return null;
  if (!input?.agent_id && !liveFile("api.json", o)) return null; // the main: only when this Aide takes restarts by the tool
  const texts = [text, ...(ti.command ? scriptsIn(text, String(input.cwd ?? process.cwd())) : [])];
  const mine = procs ?? protectedSet(ps(), process.pid);
  const why = texts.map((t) => check(t, mine)).find(Boolean);
  if (!why) return null;
  if (!input?.agent_id) return deny(`Aide: restart Aide or replace the box app only with mcp__aide__restart (${why}). `
    + `The code wraps up the roles that are working, shuts down after what is being said now is finished, and resumes after starting again. Use kind "box" if only the box app changed, "aide" if the code changed, `
    + `and build "yes" if a build is needed. Don't fall back to another command.`);
  return deny(`Aide: a role does not turn Aide off, restart it, or replace Aide.app (${why}). Do not try another way. `
    + `If your change needs a restart, finish without it and say so in your end report ("It needs a restart to take effect"); the main asks the user. `
    + `If you meant to stop something of your own, kill it by its own pid or with a pattern that matches nothing of Aide.`);
}

if (startedDirectly(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    // the side doors to Chrome and Mail (sidedoor.mjs) are checked in this same process: one node start per call
    // the checks first, on the command as the role wrote it; then the steps (steps.mjs: none declared, no change); then a
    // role's changing shell runs outside its session (detach.mjs, 2026-12-09): a restart does not cut it and does not wait
    // for it; its output and exit code stay in a file
    // verify.mjs (D89): the QA record and a push without QA first; the criteria the user OK'd after the steps
    const d = process.argv.includes("--drain") ? decideDrain(input)
      : sideDoor(input, { scriptsIn: (c, cwd) => scriptsIn(c, cwd, { paths: true }) }) ?? wideSearch(input) ?? pushGate(input) ?? sendGate(input, (c, cwd) => [c, ...scriptsIn(c, cwd, { paths: true }).filter((s) => /\.(sh|zsh|bash|command)$/.test(s.path) || /^#!.*\b(ba|z)?sh\b/.test(s.text)).map((s) => s.text)])
        ?? decide(input) ?? gate(input)
        ?? (await criteriaGate(input)) ?? wrap(input);
    if (d) process.stdout.write(JSON.stringify(d));
  } catch {}
}
