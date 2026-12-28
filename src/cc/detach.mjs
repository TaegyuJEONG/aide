// A role's background shell runs outside the role's session (2026-12-09, the user asked for this).
// Before: a role's Bash with run_in_background lived in the role's Claude Code process. A restart either killed it with the
// session (SIGTERM: the role never got its result) or left it running with no owner (SIGKILL: the role, continued, ran it a
// second time). So such a shell blocked every restart (src/restart.ts preflight). Measured in a scratch folder:
// a command started in a session of its own lived through both kinds of kill.
//
// Since the evening of 2026-12-09 every changing Bash of a role goes this way, in front or in the background (the user:
// run shell work in a terminal outside the role). A command in front that was still changing something
// called a restart off. Reading commands (changing.mjs) stay where they are: cutting them loses nothing. What differs for a
// moved command: it runs in `$SHELL -c` (no aliases or functions of Claude Code's shell snapshot, PATH is inherited), with no
// terminal and no input; Claude Code's time limit for a command in front is as before.
//
// Now the stop guard (stopguard.mjs) rewrites such a Bash to `node detach.mjs run <dir>` (wrap):
//   - wrap(): writes the command, its cwd and its owner (agent_id) to AIDE_HOME/work/bg/<tool_use_id>/ and gives the new input.
//   - run <dir>: starts a keeper in a session of its own and shows the job's output as it grows. When the job ends it exits
//     with the job's code: to the role nothing changed (Claude Code's own "background command finished" comes as before).
//   - keep <dir>: the keeper. Runs the command in the user's shell, output to out.log, pid.json, and exit.json when it ends.
//     Nothing ties it to Aide: a restart, soft or hard, does not end it.
//   - A stop of the role's shell (the user's "stop", TaskStop) ends the job too, unless a restart is under way (drain.json, or a
//     planned restart's last.json not yet read): then the job goes on and its result stays in the folder.
// After the restart the role is continued with a brief (cc/main.ts resumeCut → jobBrief): each job of that role not yet
// delivered, whether it still runs, ended (code) or died, and the file to read.
import { startedDirectly } from "./is-main.mjs";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changing } from "./changing.mjs";

const SELF = fileURLToPath(import.meta.url);
export const HOME = (env = process.env) => env.AIDE_HOME || join(homedir(), ".aide");
export const BG_DIR = (home = HOME()) => join(home, "work", "bg");
/** a finished job folder is kept this long (the role, or the role continued after a restart, reads it), then pruned */
export const KEEP_MS = 3 * 24 * 3600_000;
/** one whose output the role did get is read by nobody else */
export const KEEP_DELIVERED_MS = 3600_000;
/** a planned restart's marker this fresh means the stop of the role's shell is the restart, not the user */
export const RESTART_FRESH_MS = 5 * 60_000;
/** the command line of a wrapped call (the restart check and cc/main.ts know a detached shell by it) */
export const MARK = "detach.mjs\" run ";

const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const safeId = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
const SIGNO = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

/** The stop guard's rewrite of a role's Bash, or null (not a role's, only reading in front, nothing to run). */
export function wrap(input, o = {}) {
  const ti = input?.tool_input ?? {};
  if (!input?.agent_id || input.tool_name !== "Bash") return null;
  const command = String(ti.command ?? "");
  if (ti.run_in_background !== true && !changing({ name: "Bash", input: ti })) return null;
  if (!command.trim() || command.includes(MARK)) return null;
  const home = o.home ?? HOME();
  const id = safeId(input.tool_use_id) || `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const dir = join(BG_DIR(home), id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cmd.sh"), command);
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ id, owner: String(input.agent_id), session: input.session_id ?? "",
    cwd: String(input.cwd ?? process.cwd()), what: String(ti.description ?? "").slice(0, 200), at: new Date(o.now ?? Date.now()).toISOString() }, null, 1));
  try { prune(home, o.now); } catch {}
  const node = o.node ?? process.execPath;
  return { hookSpecificOutput: { hookEventName: "PreToolUse",
    // no permissionDecision: the rewritten call still goes through the permission check (the permit tool) as before
    updatedInput: { ...ti, command: `"${node}" "${SELF}" run "${dir}"` } } };
}

/** the job folder of a wrapped call's tool_use_id, when there is one (cc/main.ts: this shell does not block a restart) */
export function jobDir(toolUseId, home = HOME()) {
  const id = safeId(toolUseId);
  return id && existsSync(join(BG_DIR(home), id, "cmd.sh")) ? join(BG_DIR(home), id) : "";
}

/** finished job folders older than KEEP_MS (delivered ones: KEEP_DELIVERED_MS), and folders whose command never started (another
 *  hook turned the call down) older than KEEP_MS */
export function prune(home = HOME(), now = Date.now()) {
  let names = []; try { names = readdirSync(BG_DIR(home)); } catch { return; }
  for (const n of names) {
    const d = join(BG_DIR(home), n);
    try {
      const end = existsSync(join(d, "exit.json")) ? join(d, "exit.json") : existsSync(join(d, "pid.json")) ? "" : join(d, "cmd.sh");
      if (end && now - statSync(end).mtimeMs > (existsSync(join(d, "delivered")) ? KEEP_DELIVERED_MS : KEEP_MS)) rmSync(d, { recursive: true, force: true });
    } catch {}
  }
}

const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } };

/** One job: running (its keeper lives), done (exit.json), or dead (no exit and no keeper: the Mac went down, or it was killed). */
export function status(dir) {
  const meta = readJson(join(dir, "meta.json")) ?? {};
  const ex = readJson(join(dir, "exit.json")), pid = readJson(join(dir, "pid.json"));
  const state = ex ? "done" : pid && alive(pid.keeper) ? "running" : pid ? "dead" : "starting";
  return { ...meta, dir, out: join(dir, "out.log"), state, code: ex?.code, stopped: !!ex?.stopped, delivered: existsSync(join(dir, "delivered")) };
}

/** every job folder (newest first) */
export function jobs(home = HOME()) {
  let names = []; try { names = readdirSync(BG_DIR(home)); } catch { return []; }
  return names.map((n) => status(join(BG_DIR(home), n))).filter((j) => j.id).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** Lines for a role continued after a restart: its jobs whose result it never got (not delivered to its shell). */
export function jobBrief(owner, home = HOME()) {
  // "starting" = never started (its call was turned down): the role saw that itself
  return jobs(home).filter((j) => j.owner === owner && !j.delivered && j.state !== "starting").map((j) => {
    const what = j.what ? `'${j.what}'` : "background command";
    const s = j.state === "done" ? (j.stopped ? "stopped and ended" : `finished (exit code ${j.code})`) : j.state === "running" ? "still running" : "died without a result";
    const todo = j.state === "running" ? `don't run it again; wait until ${join(j.dir, "exit.json")} appears, then read the output file`
      : j.state === "done" ? "don't run it again; read the output file and continue" : "check the output file to see how far it got and rerun only what's left";
    return `Background command ${what} · ${s} · output ${j.out} · ${todo}`;
  });
}

/** a restart is under way: the stop of a role's shell is the restart's, and the job goes on */
export function restarting(home = HOME(), now = Date.now()) {
  const dir = join(home, "work", "restart");
  if (existsSync(join(dir, "drain.json"))) return true;
  const l = readJson(join(dir, "last.json"));
  return !!l && !l.seen && now - Date.parse(l.at) < RESTART_FRESH_MS;
}

/** the keeper: in a session of its own (detached), the command in the user's shell, its end written down */
function keep(dir) {
  const cmd = readFileSync(join(dir, "cmd.sh"), "utf8");
  const meta = readJson(join(dir, "meta.json")) ?? {};
  const fd = openSync(join(dir, "out.log"), "a");
  const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : "/bin/sh";
  const child = spawn(shell, ["-c", cmd], { cwd: meta.cwd && existsSync(meta.cwd) ? meta.cwd : process.cwd(), stdio: ["ignore", fd, fd], env: process.env });
  writeFileSync(join(dir, "pid.json"), JSON.stringify({ keeper: process.pid, child: child.pid, pgid: process.pid, at: new Date().toISOString() }));
  // a stop sent to the keeper reaches the child too; the keeper still writes the end
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => { try { child.kill(sig); } catch {} });
  child.on("close", (code, signal) => {
    const stopped = existsSync(join(dir, "stop"));
    writeFileSync(join(dir, "exit.json"), JSON.stringify({ code: code ?? (signal ? 128 + (SIGNO[signal] ?? 0) : 1), signal: signal ?? null, stopped, at: new Date().toISOString() }));
    closeSync(fd);
    process.exit(0);
  });
}

/** the role's side: start the keeper, show the output as it grows, exit with the job's code */
async function run(dir) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!existsSync(join(dir, "pid.json")) && !existsSync(join(dir, "exit.json")))
    spawn(process.execPath, [SELF, "keep", dir], { detached: true, stdio: "ignore", env: process.env }).unref();
  let pos = 0;
  const pump = () => {
    try {
      const f = join(dir, "out.log"), size = statSync(f).size;
      if (size <= pos) return;
      const fd = openSync(f, "r");
      while (pos < size) {
        const buf = Buffer.alloc(Math.min(size - pos, 1 << 20)), n = readSync(fd, buf, 0, buf.length, pos);
        if (!n) break;
        pos += n; process.stdout.write(buf.subarray(0, n));
      }
      closeSync(fd);
    } catch {}
  };
  // the shell stopped: by the user (the job ends too) or by a restart (the job goes on, its result stays in the folder)
  const onStop = (sig) => {
    if (!restarting()) {
      writeFileSync(join(dir, "stop"), sig);
      const p = readJson(join(dir, "pid.json"));
      if (p?.pgid) { try { process.kill(-p.pgid, "SIGTERM"); } catch {} }
    }
    process.exit(128 + SIGNO[sig]);
  };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => onStop(sig));
  const since = Date.now();
  for (;;) {
    pump();
    const ex = readJson(join(dir, "exit.json"));
    if (ex) { pump(); writeFileSync(join(dir, "delivered"), new Date().toISOString()); process.exitCode = ex.code ?? 0; return; }
    // the keeper never came up, or died without writing its end (the Mac went down)
    const p = readJson(join(dir, "pid.json"));
    if (p ? !alive(p.keeper) && !existsSync(join(dir, "exit.json")) : Date.now() - since > 10_000) {
      process.stderr.write(`\n[detach] The background command ended without a result: ${dir}\n`);
      process.exit(1);
    }
    await sleep(Date.now() - since < 2000 ? 40 : 200); // a quick command is not made slow
  }
}

if (startedDirectly(import.meta.url)) {
  const [op, dir] = process.argv.slice(2);
  if (op === "keep" && dir) keep(resolve(dir));
  else if (op === "run" && dir) void run(resolve(dir));
  else if (op === "status") process.stdout.write(JSON.stringify(dir ? status(resolve(dir)) : jobs(), null, 1) + "\n");
  else { process.stderr.write("usage: detach.mjs run|keep|status <dir>\n"); process.exit(2); }
}
