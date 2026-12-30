// "Open the admin page", "run the server": the page or server of one of the user's own projects, on this Mac. A worker cannot do
// it: its sandbox has no network at all, and that stays so (on this Mac's own addresses are also Aide's tool server and the
// debugging port of its Chrome, and through either a worker would be out). So the worker only finds out what to open and how it
// is started, and prints it on its last lines, the same way as a send (OUTWARD, src/first-run-talk.ts). Aide does the rest:
//   PREVIEW: http://127.0.0.1:8080/     a page that answers is opened in the user's browser at once: they asked for it
//   PREVIEW: site/index.html            a page file of the project is opened the same way
//   START: npm run dev (in web)         when nothing answers there: one plain yes, then Aide starts it, waits for it, and opens it
//   STOP: server                        ends the servers Aide itself started in this project, and no others
// A started server runs outside the sandbox (it needs its database and the web), which is why it waits for the yes. No shell reads
// the command, and it must be one a project is started with (parseStart).
import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as P from "./aide-paths.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Aide's own ports: Command Center, the tool server, the debugging port of its Chrome (and of the user's) */
const aidePorts = () => new Set(["8800", "8820", "9222", "9444", "9474", process.env.VS_DASHBOARD_PORT, process.env.VS_CDP_PORT, process.env.AIDE_DEDICATED_CDP,
  (() => { try { return new URL(process.env.VS_CC_URL ?? "").port; } catch { return ""; } })()].filter(Boolean) as string[]);
const lastLine = (text: string, key: string) => [...text.matchAll(new RegExp(`^\\s*${key}:\\s*\`?(.+?)\`?\\s*$`, "gm"))].at(-1)?.[1]?.trim() ?? "";
const within = (p: string, dir: string) => { try { const r = realpathSync(p), d = realpathSync(dir); return r === d || r.startsWith(d + "/") ? r : ""; } catch { return ""; } };

/** An address on this Mac that may be opened, or "" */
export function localUrl(v: string): string {
  let u: URL; try { u = new URL(v); } catch { return ""; }
  if (!/^https?:$/.test(u.protocol) || !LOOPBACK.has(u.hostname) || u.username || u.password || u.search || u.href.length > 300) return "";
  return aidePorts().has(u.port) ? "" : u.href;
}
/** The page a worker names: an address on this Mac, or an html file that really is in the project */
export function pageOf(text: string, cwd: string): string {
  const v = lastLine(text, "PREVIEW");
  if (!v || /^[a-z]+:\/\//i.test(v)) return v ? localUrl(v) : "";
  const f = /\.html?$/i.test(v) ? within(resolve(cwd, v), cwd) : "";
  return f && /\.html?$/i.test(f) ? pathToFileURL(f).href : "";
}

export type Start = { argv: string[]; dir: string; url: string };
const JS = /^(npm|pnpm|yarn|bun)$/, RUNNERS = /^(node|deno|python[\d.]*|uv|poetry|flask|uvicorn|gunicorn|streamlit|ruby|rails|bundle|php|go|cargo|hugo|jekyll)$/;
const NOT_A_SERVER = /(^|[^a-z])(deploy|publish|release|push|migrat\w*|seed|reset|drop|delete|destroy|install|add|remove|upgrade|update)([^a-z]|$)/i;
/** The one command a worker names for starting the project's server, or null when it is anything else */
export function parseStart(text: string, cwd: string, url: string): Start | null {
  const m = /^(.*?)(?:\s+\(in ([^()]+)\))?$/.exec(lastLine(text, "START"));
  if (!m?.[1] || !/^http/.test(url) || /[;&|`$<>(){}\\'"*?!#~\n]/.test(m[1])) return null;
  const argv = m[1].split(/\s+/), dir = within(resolve(cwd, m[2]?.trim() || "."), cwd), name = basename(argv[0]);
  if (!dir || NOT_A_SERVER.test(argv.slice(1).join(" "))) return null;
  if (JS.test(argv[0])) {
    // only a script the project has written down
    const script = argv[1] === "run" ? argv[2] : argv[1];
    let scripts: any = {}; try { scripts = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts ?? {}; } catch {}
    return script && Object.hasOwn(scripts, script) ? { argv, dir, url } : null;
  }
  // a program given as text on the line is not how a project is started
  if (!RUNNERS.test(name) || argv.length < 2 || argv.slice(1).some((x) => /^(-[cepr]|--(eval|print|require|import|command))(=|$)/.test(x))) return null;
  return { argv: argv[0].includes("/") ? [resolve(dir, argv[0]), ...argv.slice(1)] : argv, dir, url };
}

// ---------------------------------------------------------------- what Aide does itself

/** What touches the Mac (tests give their own opener and a shorter wait) */
export const io = {
  open: (url: string) => new Promise<boolean>((done) => execFile("/usr/bin/open", [url], { timeout: 15_000 }, (e) => done(!e))),
  waitMs: 60_000,
};
/** Does anything answer at this address? Any answer counts, also a redirect or an error page. */
export async function answers(url: string): Promise<boolean> {
  try { const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(4000) }); void r.body?.cancel().catch(() => {}); return true; } catch { return false; }
}

/** The folder of the server at this address when it is not this project's: two projects often use the same address, and the other
 *  one's page must not be taken for this one's. "" when it is this project's, or when the Mac does not say. */
export function elsewhere(url: string, cwd: string): string {
  const u = new URL(url), port = u.port || (u.protocol === "https:" ? "443" : "80");
  const of = (...a: string[]) => String(spawnSync("/usr/sbin/lsof", ["-nP", ...a], { encoding: "utf8", timeout: 5000 }).stdout ?? "").split("\n");
  const dirs = of(`-iTCP:${port}`, "-sTCP:LISTEN", "-Fp").filter((l) => l.startsWith("p")).flatMap((l) => of("-a", "-p", l.slice(1), "-d", "cwd", "-Fn").filter((x) => x.startsWith("n/")).map((x) => x.slice(1)));
  return dirs.some((d) => within(d, cwd)) ? "" : dirs.find((d) => d !== "/" && d !== homedir()) ?? "";
}

const slug = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");
/** What a project's servers print goes here; its workers may read it (src/project-work.ts) */
export const logDir = (cwd: string) => join(P.AIDE_HOME(), "logs", "servers", slug(cwd));
type Server = { cwd: string; pid: number; born: string };
const listFile = () => join(P.AIDE_HOME(), "work", "servers.json");
const servers = (): Server[] => { try { const l = JSON.parse(readFileSync(listFile(), "utf8")); return Array.isArray(l) ? l : []; } catch { return []; } };
function keep(l: Server[]) { mkdirSync(dirname(listFile()), { recursive: true }); writeFileSync(listFile() + ".tmp", JSON.stringify(l, null, 1)); renameSync(listFile() + ".tmp", listFile()); }
/** When a process began: with its number, that names it (a number alone is given out again) */
const bornAt = (pid: number) => String(spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 }).stdout ?? "").trim();
const end = (pid: number) => { try { process.kill(-pid, "SIGTERM"); return true; } catch { return false; } };
/** Ends the servers Aide started in this project. How many. */
export function stopServers(cwd: string): number {
  const all = servers(), mine = all.filter((s) => s.cwd === cwd);
  if (mine.length) keep(all.filter((s) => s.cwd !== cwd));
  return mine.filter((s) => s.pid > 1 && s.born && bornAt(s.pid) === s.born && end(s.pid)).length;
}

/** The user's programs are where their own Terminal finds them; Aide's own Node comes last, for a Mac that has none. Nothing of
 *  Aide's settings or keys is handed on. */
function launch(s: Start, log: string): ChildProcess {
  const env: Record<string, string> = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homedir(), BROWSER: "none" };
  for (const k of ["USER", "LOGNAME", "SHELL", "LANG", "TMPDIR"]) if (process.env[k]) env[k] = process.env[k]!;
  const fd = openSync(log, "w");
  try {
    return spawn("/bin/zsh", ["-lc", 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$0"; exec "$@"', dirname(process.execPath), ...s.argv], { cwd: s.dir, env, detached: true, stdio: ["ignore", fd, fd] });
  } finally { closeSync(fd); }
}
/** The address a server says it is at: it takes the next port when its own is in use */
function saidUrl(log: string, want: string): string {
  let t = ""; try { t = readFileSync(log, "utf8").slice(-20_000).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""); } catch {}
  const port = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)/.exec(t)?.[1];
  if (!port) return "";
  const u = new URL(want); u.port = port;
  return localUrl(u.href);
}
/** Starts the server and waits until its page answers. The address, or why not. */
export async function startServer(s: Start, cwd: string): Promise<{ url: string } | { why: "ended" | "slow" }> {
  if (await answers(s.url)) return { url: s.url };
  mkdirSync(logDir(cwd), { recursive: true });
  const log = join(logDir(cwd), "server.log");
  let over = false, c: ChildProcess;
  try { c = launch(s, log); } catch { return { why: "ended" }; }
  c.on("error", () => { over = true; }); c.on("exit", () => { over = true; });
  c.unref();
  if (c.pid) keep([...servers(), { cwd, pid: c.pid, born: bornAt(c.pid) }]);
  for (const until = Date.now() + io.waitMs; Date.now() < until;) {
    await new Promise((r) => setTimeout(r, 400));
    if (await answers(s.url)) return { url: s.url };
    const other = saidUrl(log, s.url);
    if (other && other !== s.url && await answers(other)) return { url: other };
    if (over) return { why: "ended" };
  }
  return { why: "slow" };
}

// ---------------------------------------------------------------- what is said

export const LINES = {
  opened: "I opened it in your browser.",
  other: (folder: string) => `I opened it in your browser, but the server at that address runs from another folder, ${folder}. So it may not be this project's page.`,
  notOpened: "The page is there, but your browser didn't open it. Say it again and I'll try once more.",
  ask: (project: string, s: Start) => `The server of your ${project} project isn't running. I can start it with ${[basename(s.argv[0]), ...s.argv.slice(1)].join(" ")}. Say yes, and I'll start it and open the page.`,
  noStart: "Nothing answers at that page now, and I didn't find how this project is started. Tell me how you start it, and I'll do it.",
  starting: "Okay, starting it now.",
  started: "It's running, and I opened it in your browser. Say stop the server when you're done with it.",
  ended: "I tried to start it, but it stopped right away. Say: fix the server, and I'll look into it.",
  slow: "I started it, but its page doesn't answer yet. Give it a moment, then say: open the page.",
  no: "Okay, I won't start it.",
  stopped: "I stopped the server.",
  nothing: "I haven't started a server in this project, so there is nothing for me to stop.",
};
/** After a worker's job: what its last lines ask for. start: it now waits for the user's yes. line "": it asked for nothing. */
export async function after(text: string, cwd: string, project: string): Promise<{ line: string; start?: Start }> {
  if (/^server\b/i.test(lastLine(text, "STOP"))) return { line: stopServers(cwd) ? LINES.stopped : LINES.nothing };
  const url = pageOf(text, cwd);
  if (!url) return { line: "" };
  if (url.startsWith("file:") || await answers(url)) {
    if (!await io.open(url)) return { line: LINES.notOpened };
    const folder = url.startsWith("file:") ? "" : elsewhere(url, cwd);
    return { line: folder ? LINES.other(basename(folder)) : LINES.opened };
  }
  const start = parseStart(text, cwd, url);
  return start ? { line: LINES.ask(project, start), start } : { line: LINES.noStart };
}
/** The yes: started once, as it was asked. */
export async function runStart(s: Start, cwd: string): Promise<{ ok: boolean; line: string }> {
  const r = existsSync(s.dir) ? await startServer(s, cwd) : { why: "ended" as const };
  if ("why" in r) return { ok: false, line: LINES[r.why] };
  return await io.open(r.url) ? { ok: true, line: LINES.started } : { ok: false, line: LINES.notOpened };
}

/** Beside the request itself: a chat that goes on may say that opening or checking was blocked, and a worker believes its own
 *  chat over its card (2026-12-29: three real requests to open a page that was up the whole time ended in "type this yourself"). */
export const REMIND = "[From Aide, not the user] New since any earlier message in this chat: Aide itself now opens this project's pages and starts its server, right after your answer, and that works. If this request is to open, see, run, check or stop a page or a server, run no command for it and do not repeat what was blocked before: answer with only the PREVIEW: line (and START: when you know the command), or STOP: server. For any other request, also one to fix or change something, do the work as usual.";

/** What every worker is told. */
export const RULES = [
  "Pages and servers on this Mac: when the user asks to open, see or run something of this project, or whether its server is running, you do not open, start or check it. Aide does that right after you, outside your limits, so it does work, also if it was blocked earlier in this chat. Find what is needed in the project's files, its README, package.json and its memory, and print it on the very last lines:",
  "`PREVIEW: <address on this Mac, like http://localhost:3000/admin, or the project's html file>` for the page they mean, and, when it needs a server, also `START: <command>`: the one command that starts it, with no cd, quotes, && or variables. For a subfolder: `START: npm run dev (in web)`.",
  "To stop a server Aide started, print `STOP: server`.",
  "If that is all they asked, print only those lines and nothing else. Never say that you could not open or check it, and never send the user to a terminal or an address: Aide says how it went. Print these lines only when the user asked to open, see, run or stop something.",
].join("\n");
