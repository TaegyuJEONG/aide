// One start for a preview of the first run, without installing Aide.app:
//
//   npx tsx scripts/preview/run.mts [--port 8765] [--keep] [--voice <folder of recorded lines>]           the sample walk
//   npx tsx scripts/preview/run.mts --real [--continue] [--open] [--beta-dir <folder>] [...]                 the real first run
//
// --real: HOME is the user's own, so their Claude Code, their projects and their GitHub. Aide's memory and Command Center's
// data are in a folder of the beta (~/.aide-beta, beta-home.mjs), emptied at every start unless --continue. The everyday
// Aide and its ~/.aide are never read or written. What follows is about the sample walk.
//
// Real: the Command Center server and its welcome page, the first-run engine (src/first-run-talk.ts watch and heard,
// src/first-run-card.ts) and the last step's jobs (src/first-job.ts), all on a throwaway HOME with a made-up sample project
// and made-up Claude Code chats, removed on exit.
// Stand-ins, drawn by shell.html: Aide's card, its voice, the talk key and the Mac's permission pop-ups. Claude Code is
// scripts/preview/claude-stand-in.mjs. Nothing here touches this Mac's own settings, chats or Aide.
//
// The shell and the welcome page are one origin: GET / is shell.html, GET /state and POST /act are the shell's own, /sample/
// is the sample project, /voice/<hash>.wav a recorded line (only with --voice), and every other path goes to the Command
// Center server.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync as rmOnce, statSync, utimesSync, writeFileSync } from "node:fs";
import { utimesSync as utimes1 } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hold, letGo, lockAt, prepare, waiting } from "./beta-home.mjs";
import { claudeState, findProgram, ownEnv, problemPage, PROBLEM, usual } from "./real.mjs";

const rmSync = (f: string, o: any) => { for (let k = 0; ; k++) try { return rmOnce(f, { maxRetries: 8, retryDelay: 60, ...o }); } catch (e) { if (k > 5) throw e; } };
await import("../../command-center/cc/clock.js" as string); // first: everything below goes by it
const CLK = (globalThis as any).__clk;
const HERE = dirname(fileURLToPath(import.meta.url)), REPO = resolve(HERE, "../..");
const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const after = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] ?? "" : "");
const WANT = Number(after("--port")) || 0;
const REAL = args.includes("--real"), CONTINUE = args.includes("--continue"), OPEN = args.includes("--open");
/** Recorded lines, named by the design's hash of their words. Without the folder (or a line's file) the words show with no sound. */
const VOICE = after("--voice") ? resolve(after("--voice")) : "";
/** how long a spoken line lasts here; 1 is the recording's own length, or about a real voice (tests make it shorter) */
const SPEECH = Number(process.env.VS_PREVIEW_SPEECH ?? 1);
/** shell.html's hash of a line: the name of its recording */
const hashOf = (t: string) => { let h = 5381; for (let k = 0; k < t.length; k++) h = (h * 33 + t.charCodeAt(k)) >>> 0; return h.toString(16); };
/** The name of a line's recording, or "": there is none. A line with a name nobody recorded plays the one without the name. */
function clipOf(line: string): string {
  const name = C.step()?.name, bare = name ? line.replace(` ${name}`, "") : line;
  return VOICE ? [line, bare].map(hashOf).find((h) => existsSync(join(VOICE, `${h}.wav`))) ?? "" : "";
}
/** How long a line's recording is in ms (its wav header), or 0: there is none */
function recorded(line: string): number {
  const clip = clipOf(line);
  if (!clip) return 0;
  try {
    const b = readFileSync(join(VOICE, `${clip}.wav`));
    let rate = 0;
    for (let i = 12; i + 8 <= b.length; i += 8 + b.readUInt32LE(i + 4) + (b.readUInt32LE(i + 4) & 1)) {
      const id = b.toString("latin1", i, i + 4);
      if (id === "fmt ") rate = b.readUInt32LE(i + 16);
      if (id === "data" && rate) return Math.round((b.readUInt32LE(i + 4) / rate) * 1000);
    }
  } catch {}
  return 0;
}

// ---------- ports ----------
const freePort = () => new Promise<number>((done, fail) => { const s = tcp(); s.on("error", fail); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });

const tell = (...lines: string[]) => lines.forEach((l) => console.log(l));
const openPage = (url: string) => { if (OPEN) spawn("open", [url], { stdio: "ignore" }).on("error", () => {}); };

// the sample walk's "real form" (sample-form/): filled by the engine in a Chrome with no window
const SF = await import("./sample-form/serve.mjs" as string);

// ---------- the home: a throwaway one with the sample, or the user's own with the beta's folder for Aide ----------
const python = String(spawnSync("/bin/sh", ["-c", "command -v python3"], { encoding: "utf8" }).stdout).trim() || "/usr/bin/python3";
let env: Record<string, string>;
let ROOT = "", HOME = "";
let LOCK = "";
let PORT = 0, PAGE_OPENED = false, HELD = "";
const HELD_LINE: Record<string, string> = {
  change: "A change in your project still waits for Keep or Undo, so the beta goes on where you were.",
  job: "The beta was closed in the middle of a job, so it goes on where you were.",
};
if (REAL) {
  HOME = homedir();
  const beta = resolve(after("--beta-dir") || process.env.AIDE_BETA_DIR || join(HOME, ".aide-beta"));
  // one beta at a time: a second start would empty the folder of the first
  try {
    const at = JSON.parse(readFileSync(join(beta, "running.json"), "utf8"));
    process.kill(at.pid, 0);
    if ((await fetch(`http://127.0.0.1:${at.port}/state`)).ok) { tell(`The beta is already running: http://127.0.0.1:${at.port}/`); openPage(`http://127.0.0.1:${at.port}/`); process.exit(0); }
  } catch {}
  // the same from the first moment on, while one is still starting or waits for a sign-in (its file is beside the beta's folder)
  if (!(LOCK = hold(`${beta}.lock`))) {
    const { port } = lockAt(`${beta}.lock`);
    tell("The beta is already starting in another window. Go on there, or close that window first.");
    if (port) openPage(`http://127.0.0.1:${port}/`);
    process.exit(0);
  }
  process.on("exit", () => letGo(LOCK));
  tell("Aide beta uses your own Claude Code and your own projects.", "It reads your files only after you say yes. Close this window to stop.");
  env = ownEnv(process.env) as Record<string, string>;
  env.PATH = [...new Set([...(env.PATH ?? "/usr/bin:/bin").split(":"), ...usual(HOME)])].join(":");
  // Claude Code first: without it nothing is started and nothing is written
  const find = () => (process.env.VS_CLAUDE ? resolve(process.env.VS_CLAUDE) : findProgram("claude", env.PATH, HOME));
  let claude = find(), state = claudeState(claude, env);
  if (state) {
    tell("", ...PROBLEM[state as "missing" | "signedout"]);
    let port = 0;
    const page = createServer((_q, res) => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(problemPage(state)); });
    await new Promise<void>((done) => page.listen(WANT, "127.0.0.1", () => { port = (page.address() as any).port; done(); }));
    PORT = port;
    writeFileSync(LOCK, JSON.stringify({ pid: process.pid, port }));
    tell(`http://127.0.0.1:${port}/`); openPage(`http://127.0.0.1:${port}/`); PAGE_OPENED = true;
    while (state) { await new Promise((r) => setTimeout(r, Number(process.env.VS_BETA_RECHECK_MS ?? 4000))); claude = find(); state = claudeState(claude, env); }
    page.closeAllConnections();
    await new Promise((r) => page.close(r));
    tell("Claude Code is ready.");
  }
  // a change that still waits for Keep or Undo, or a job cut off: go on there, its undo copy is in this folder
  HELD = waiting(beta);
  try { ROOT = prepare(beta, { keep: CONTINUE || !!HELD, home: HOME }); }
  catch (e: any) { tell(String(e?.message ?? e)); process.exit(1); }
  rmSync(join(ROOT, "held.json"), { force: true });
  if (HELD && !CONTINUE) tell(HELD_LINE[HELD]);
  const [chrome, mux] = [await freePort(), await freePort()];
  Object.assign(env, {
    AIDE_HOME: join(ROOT, "aide"), CC_DATA: join(ROOT, "cc-data"), CC_NODE: process.execPath, VS_CLAUDE: claude, VS_LOCALE: "en-US",
    CC_NO_REFRESH: "1", AIDE_URL: "http://127.0.0.1:9", VS_TRANSLATIONS: join(ROOT, "translations.json"),
    // Aide's own browser, if a step opens one: its own profile and ports, never the everyday Aide's
    VS_BROWSER_PROFILE: join(ROOT, "chrome-profile"), VS_CDP_PORT: String(chrome), AIDE_AB_CDP: String(chrome), AIDE_MUX_PORT: String(mux), AIDE_DEDICATED_MUX_PORT: String(mux),
    AIDE_MUX_URL: `http://127.0.0.1:${mux}`, AIDE_CC_LABEL: "tech.talktoaide.aide-beta.none",
    // the card and its switches are drawn on the page: nothing is read through Aide.app (src/first-job-linkedin.ts)
    AIDE_BETA: "1",
  });
} else {
  ROOT = realpathSync(mkdtempSync(join(tmpdir(), "aide-preview-")));
  HOME = join(ROOT, "home");
}
const AIDE = REAL ? env!.AIDE_HOME : join(HOME, ".aide"), BIN = join(ROOT, "bin"), DATA = join(ROOT, "cc-data");
const SAMPLE = REAL ? "" : join(HOME, "projects", "soup-shelf"), MAC_LOG = join(ROOT, "mac-calls.log");

// The sample: nothing of the caller's environment comes along (no keys, no logins), and what would reach the real Mac is a stand-in.
if (!REAL) env = {
  HOME, AIDE_HOME: AIDE, TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8", VS_LOCALE: "en-US",
  PATH: [BIN, dirname(process.execPath), dirname(python), "/usr/bin", "/bin"].join(":"),
  CC_DATA: DATA, // a request put on the Later list (src/later.ts) stays in this throwaway home
  VS_CLAUDE: join(BIN, "claude"), VS_NEW_PROJECTS_DIR: join(HOME, "Aide Projects"), CC_NODE: process.execPath,
  VS_GH: "", // no GitHub in the sample, whatever is signed in on this Mac
  VS_SAMPLE: "1", // the Command Center shows its example Data sources (cc/server.py)
  VS_FORM_HEADLESS: "1", ...(process.env.VS_CHROME ? { VS_CHROME: process.env.VS_CHROME } : {}),
  ...(process.env.VS_FIRST_RUN_PACE ? { VS_FIRST_RUN_PACE: process.env.VS_FIRST_RUN_PACE } : {}),
};
for (const k of Object.keys(process.env)) delete process.env[k];
Object.assign(process.env, env!);

const script = (name: string, body: string) => { writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`); chmodSync(join(BIN, name), 0o755); };
function makeBin() {
  mkdirSync(BIN, { recursive: true });
  for (const n of ["open", "osascript", "launchctl", "security"]) script(n, `echo "${n} $*" >> "${MAC_LOG}"\nexit 0`);
  // the screen check gets a picture here that is not one: its answer is made up too. All other calls go to the stand-in.
  const fish = JSON.stringify({ type: "result", is_error: false, session_id: "preview-look", result: '{"fish": true, "same": false, "sees": "a black ink fish"}' });
  script("claude", `case "$*" in *"You get a picture"*"--input-format stream-json"*) cat >/dev/null; echo '${fish}'; exit 0;; esac\nexec "${process.execPath}" "${join(HERE, "claude-stand-in.mjs")}" "$@"`);
}

const me = (f: string) => join(AIDE, "me", f);
const writeJson = (f: string, v: unknown) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 1) + "\n"); };
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const now = () => new Date().toISOString();

/** The home at the last page: the steps before it are over, both switches are on, and the user is called Sam. */
function toLastPage() {
  writeJson(me("permissions.json"), { accessibility: true, screen: true, microphone: "authorized", speech: "authorized", at: now() });
  writeJson(me("first-run.json"), { step: "start", view: "pick", name: "Sam", started_at: now(), opened_at: now(), path: "continue" });
  T.rememberName("Sam");
}
const KITS: Record<string, any> = JSON.parse(readFileSync(join(HERE, "kits.json"), "utf8"));
const PAGE_HEAD = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TITLE</title>
<style>
body{font:17px/1.5 ui-serif,Georgia,serif;max-width:560px;margin:48px auto;padding:0 20px;color:#171717;background:#fff}
h1{margin:0 0 4px}p{margin:0 0 20px;color:#555}
ul{list-style:none;padding:0}li{padding:12px 2px;border-bottom:1px solid #e5e5e5}li span{color:#777;font-size:14px;margin-left:8px}
button{font:inherit;font-size:14px;margin-left:8px}textarea{width:100%;box-sizing:border-box;font:inherit}
</style>
`;
/** A sample chat: what the user said and what Claude Code answered, in turn */
const chatOf = (lines: string[], cwd: string, sessionId: string, day: string) => lines.map((t, k) => JSON.stringify(k % 2 ? { type: "assistant", cwd, sessionId, timestamp: `${day}T10:0${k}:00Z`, message: { role: "assistant", content: [{ type: "text", text: t }] } } : { type: "user", cwd, sessionId, timestamp: `${day}T10:0${k}:00Z`, message: { role: "user", content: t } })).join("\n") + "\n";
/** The home as a new Mac has it after the installer: the voice step, nothing allowed, one project Claude Code worked in.
 *  The sample walk only: it empties the home it is given, so it refuses any home that is not the throwaway one. */
async function makeHome() {
  if (REAL || !HOME.startsWith(ROOT + sep)) throw new Error("the sample home is only ever a throwaway one");
  for (const d of [HOME, DATA]) for (let k = 0; ; k++) { try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); break; } catch (e) { if (k > 5) { console.log(`(not cleared: ${e})`); break; } } }
  mkdirSync(join(AIDE, "me"), { recursive: true });
  cpSync(join(HERE, "sample-project"), SAMPLE, { recursive: true });
  const git = (...a: string[]) => spawnSync("git", ["-C", SAMPLE, "-c", "user.name=Sample", "-c", "user.email=sample@example.com", "-c", "core.hooksPath=/dev/null", ...a], { stdio: "ignore", timeout: 10_000 });
  if (spawnSync("xcode-select", ["-p"], { timeout: 5000 }).status === 0) { git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "First version", "--date", "2026-01-08T10:00:00Z"); }
  const chats = join(HOME, ".claude", "projects", SAMPLE.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(chats, { recursive: true });
  for (const f of readdirSync(join(HERE, "sample-chats"))) writeFileSync(join(chats, f), readFileSync(join(HERE, "sample-chats", f), "utf8").replaceAll("__CWD__", SAMPLE));
  // more projects of the made-up user, for the last page's list
  for (const [i, name] of ["Pottery Club", "Job Search", "Trip Planner", "Photo Book", "Garden Diary", "Team Website"].entries()) {
    const at = join(HOME, "projects", name.toLowerCase().replace(/ /g, "-")), id = `4444444${i}-4444-4444-8444-444444444444`, dir = join(HOME, ".claude", "projects", at.replace(/[^A-Za-z0-9]/g, "-"));
    cpSync(join(HERE, "sample-project"), at, { recursive: true });
    for (const f of ["index.html", "README.md", "app.js"]) writeFileSync(join(at, f), readFileSync(join(at, f), "utf8").replaceAll("Soup Shelf", name));
    mkdirSync(dir, { recursive: true });
    const about: Record<string, string> = { "Pottery Club": "A booking page for a small pottery studio.", "Job Search": "Keeps the jobs you want to apply for, and when they close.", "Trip Planner": "Plans a weekend trip for a group.", "Photo Book": "Makes a printed book from phone photos.", "Garden Diary": "Remembers what you planted, and when.", "Team Website": "A website for a local football team." };
    // its own page and its own last chat (kits.json), so what Aide suggests there fits it
    const kit = KITS[name.toLowerCase().replace(/ /g, "-")];
    for (const f of ["app.js", "recipes.js"]) rmSync(join(at, f));
    writeFileSync(join(at, "index.html"), `${PAGE_HEAD.replace("TITLE", name)}<body>\n<h1>${name}</h1>\n<p id="about">${about[name]}</p>\n<ul id="list">\n${kit.list.map(([a, b]: string[]) => `<li>${a}<span>${b}</span></li>`).join("\n")}\n</ul>\n</body>\n`);
    writeFileSync(join(at, "README.md"), `# ${name}\n\n${about[name]}\n\nA made-up sample project for the Aide preview. No company, person or number in it is real.\n`);
    if (!i) writeFileSync(join(dir, "55555555-5555-4555-8555-555555555555.jsonl"), ["I'm Sam, based in Portugal. I make this with Rita from my pottery class.", "18 people in the studio use it every week.", "Today they write their names on a paper list on the wall."].map((content, k) => JSON.stringify({ type: "user", cwd: at, sessionId: "55555555-5555-4555-8555-555555555555", timestamp: `2026-04-1${k}T10:00:00Z`, message: { role: "user", content } })).join("\n") + "\n");
    writeFileSync(join(dir, `${id}.jsonl`), chatOf(kit.chat, at, id, `2026-04-${String(20 - i)}`));
  }
  // the list of projects has the newest first: Soup Shelf today, Pottery Club yesterday, and so on
  ["soup-shelf", "pottery-club", "job-search", "trip-planner", "photo-book", "garden-diary", "team-website"].forEach((name, i) => {
    const dir = join(HOME, ".claude", "projects", join(HOME, "projects", name).replace(/[^A-Za-z0-9]/g, "-")), at = Date.now() / 1000 - i * 86_400;
    for (const f of readdirSync(dir)) utimesSync(join(dir, f), at, at);
  });
  // what each part of the walk needs in the sample home: scripts/preview/sample-*/setup.mjs
  const own = new Set<string>();
  for (const d of readdirSync(HERE).filter((d) => d.startsWith("sample-")).sort()) {
    const f = join(HERE, d, "setup.mjs");
    if (!existsSync(f)) continue;
    await (await import(pathToFileURL(f).href)).setup({ HOME, AIDE, BIN, projects: join(HOME, "projects") });
    own.add(d);
  }
  // the project the example of "Continue a project" is about: a page with a PRD on it. Worked on last, so it is first in the list
  {
    const at = join(HOME, "projects", "prd-writer"), dir = join(HOME, ".claude", "projects", at.replace(/[^A-Za-z0-9]/g, "-")), id = "66666666-6666-4666-8666-666666666666", when = Date.now() / 1000 + 1;
    cpSync(join(HERE, "sample-prd"), at, { recursive: true }); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), chatOf(["Make the PRD fit on one page.", "It fits on one page now.", ...KITS["prd-writer"].chat], at, id, "2026-04-21"));
    utimes1(join(dir, `${id}.jsonl`), when, when);
  }
  freshState();
}
/** A new user's first run: nothing allowed yet, and the example project that ships with Aide. */
function freshState() {
  writeJson(me("first-run.json"), { step: "voice" });
  // the real beta has no microphone: the card's pop-ups are answered as usual, and every line asks to type
  writeJson(me("permissions.json"), { accessibility: false, screen: false, microphone: "notDetermined", speech: "notDetermined", ...(REAL ? { typed: true } : {}), at: now() });
  writeJson(join(AIDE, "voice-status.json"), { state: "ready" });
  const seed = spawnSync(python, ["-m", "cc.fundraising", "seed", "--home", AIDE, "--data", DATA], { cwd: join(REPO, "command-center"), env: env!, encoding: "utf8", timeout: 30_000 });
  if (seed.status !== 0) console.log(`(the example project was not made: ${seed.stderr.trim().slice(-300)})`);
}

if (!REAL) { makeBin(); await makeHome(); }
else {
  mkdirSync(join(AIDE, "me"), { recursive: true });
  // --continue keeps where the user was; a fresh start begins at the first screen
  if (!((CONTINUE || HELD) && existsSync(me("first-run.json")))) freshState();
}
// the server's own words, errors too: kept beside the throwaway home, gone with it (--keep leaves no terminal to write to)
const CC_LOG = openSync(join(ROOT, "command-center.log"), "a");
const CC = await freePort();
let server: ChildProcess | null = spawn(python, ["-m", "cc.server", "--port", String(CC)], {
  cwd: join(REPO, "command-center"), stdio: ["ignore", CC_LOG, CC_LOG], detached: KEEP,
  env: { ...env!, CC_DATA: DATA, CC_NO_REFRESH: "1", AIDE_URL: "http://127.0.0.1:9", PYTHONDONTWRITEBYTECODE: "1" },
});

// ---------- the real engine (imported only now: it reads the home set above) ----------
const C = await import("../../src/first-run-card.ts");
const T = await import("../../src/first-run-talk.ts");
const FJ = await import("../../src/first-job.ts");
const UP = await import("../../src/user-projects.ts");
const taskLog = await import("../../src/tasks.ts");
const B = await import("../../src/first-run-buttons.ts");

const K = await import("../../src/first-job-agents.ts");
const G = await import("../../src/first-job-things.ts");
// ---------- Aide's voice and card, as stand-ins ----------
/** The fish as the page drew it (POST /act {picture}), a base64 PNG */
let PICTURE = "";
type Item = { id: string; icon: string; title: string; state: string; kind?: string; details?: string[] };
type Card = { id: string; pack: string; role: string; title: string; state: string; model: string; reply: string; steps: any[]; [k: string]: unknown };
const fresh = () => ({ line: "", voiced: false, heard: "", until: 0, ms: 0, sound: null as { at: number; ms: number } | null, said: 0, queue: [] as string[], held: false, away: false, working: 0,
  activity: [] as Item[], why: "", pack: "", cards: [] as Card[], jobs: new Map<string, Card>(), lines: new Map<string, any>(),
  point: null as { url: string; text: string; job: string; asked?: boolean } | null, answered: new Set<string>(), heardCards: new Map<string, string>() });
let S = fresh();

const lasts = (l: string) => (recorded(l) || C.lineMs(l)) * SPEECH;
/** The shell plays the line and says when it sounds and when it has ended (POST /act {voice}); until it does, and in a test with
 *  no shell, the line's own length counts. LATE: how long the shell may take to begin. STALL: a line that sounds ends when the
 *  shell says so; on a busy Mac a recording can stand still for a moment, so its end may come this much later. */
const LATE = 900, STALL = 5000;
let shellSpeaks = false;
function voice(line: string) {
  const now = Date.now();
  S.line = line; S.voiced = true; S.said = now; S.ms = lasts(line);
  const waits = shellSpeaks && (REAL || !!clipOf(line)); // the sample: a line with no recording has no sound to wait for
  S.sound = waits ? null : { at: now, ms: S.ms };
  S.until = now + S.ms + (waits ? LATE : 0);
}
function sounds(on: boolean, line: string) {
  shellSpeaks = true;
  if (line !== S.line || !S.voiced) return;
  const now = Date.now();
  if (on) { S.sound = { at: now, ms: S.ms }; S.until = now + S.ms + STALL; }
  else if (S.sound) S.until = now;
}
function say(line: string) { if (!line) return; if (Date.now() < S.until || S.held) S.queue.push(line); else voice(line); }
const speaking = () => Date.now() < S.until || S.queue.length > 0;
/** the line that waits for its sound longer than LATE is taken as begun */
const sound = () => S.sound ?? (Date.now() - S.said > LATE ? (S.sound = { at: Date.now(), ms: S.ms }) : null);
function hush() { S.until = 0; S.queue = []; }
setInterval(() => { if (!S.held && Date.now() >= S.until && S.queue.length) voice(S.queue.shift()!); }, 50);

/** The card at a place of the first run, as src/coworker.ts dressFirstRun draws it: the look and the example cards are the
 *  engine's own (src/first-run-card.ts). */
function dress(key: string) {
  const look = C.lookOf(key), name = C.step()?.name;
  S.activity = look ? [{ id: "first-run", icon: look.icon, title: look.title, state: look.over ? "done" : "run" }] : [];
  if (name && key === "name/hi") S.activity.push({ id: "first-run-name", kind: "memory", icon: "brain", title: `Name: ${name}`, state: "done" });
  // the hand-over is seen too: Aide called a subagent, and goes on
  if (key === "apply/fill" || key === "apply/filled") S.activity.unshift({ id: "called", icon: "person.2.fill", title: "Called a subagent: the Applier", state: "done" });
  if (["see/", "project/", "apply/", "change/", "start/pick"].includes(key)) S.heard = "";
  S.why = look?.why ?? ""; S.pack = look?.pack ?? "";
  S.cards = C.exampleCards(key) as unknown as Card[];
  heardAlready();
  // a job's page stays while its phase changes; state() lets go of it when the job is another one
  if (key !== "start/job" && key !== "start/end") S.point = null;
}

/** A report that was heard or skipped loses its buttons, as in the app */
function heardAlready() {
  for (const c of S.cards as any[]) { const after = S.heardCards.get(c.role); if (after && c.hear) { delete c.hear; c.reply = after; } }
}

/** A page Aide opens: a file of the sample or of a new project is served over http, so the shell can show it. */
const served = new Map<string, string>();
function pageUrl(url: string): string {
  if (!url.startsWith("file://")) return url;
  const file = fileURLToPath(url.split("#")[0]);
  const real = existsSync(file) ? realpathSync(file) : file;
  if (SAMPLE && real.startsWith(SAMPLE + sep)) return `/sample/${real.slice(SAMPLE.length + 1).split(sep).join("/")}`;
  if (!real.startsWith(HOME + sep)) return url;
  const id = `made${served.size + 1}`;
  served.set(id, dirname(real));
  return `/made/${id}/${real.split(sep).pop()}`;
}

/** A page as the shell gets it: with the job it was opened for, so the next job opens it anew, also the same one */
const opened = (url: string, text = "") => ({ url: pageUrl(url), text, job: FJ.jobNow()?.id ?? "" });

const note = (t: any) => { try { taskLog.record(t); } catch (e: any) { console.log(`(no task line: ${e?.message ?? e})`); } };
const deps: import("../../src/first-run-talk.ts").Deps = {
  say,
  quiet: hush,
  speaking,
  card: (l) => { if (l && !speaking()) { S.line = l; S.voiced = false; } },
  point: async (o) => { if (FJ.jobNow()?.kind === "fix") return true; // the session shows the project's page itself
    S.point = opened(o.url, o.text); return true; },
  openPreview: async (url) => { if (FJ.jobNow()?.kind === "fix") return; S.point = opened(url); },
  open: async (url) => { S.point = { ...opened(url), asked: true }; }, // the Open button of an app: it stays until the user goes back
  // the real beta has no picture of the screen: the page sends the drawing it shows, and nothing else of the Mac
  see: async () => (readJson(me("permissions.json"))?.screen ? (REAL ? PICTURE || null : Buffer.from("preview").toString("base64")) : null),
  remembered: (l) => { S.activity.push({ id: `memory-${S.activity.length}`, kind: "memory", icon: "brain", title: l, state: "done" }); },
  // the same task lines as Aide writes, so the board shows the job (src/coworker.ts firstJob)
  job: {
    start: (j) => {
      let pack = j.pack;
      if (!j.known) try { pack = UP.ensure(j.cwd)?.name ?? pack; } catch {}
      for (const [k, c] of S.jobs) if (c.state !== "run") S.jobs.delete(k);
      const t = { id: j.id, at: now(), status: "running", pack, role: j.role, model: j.model, goal: j.asked.slice(0, 120), words: j.asked, cwd: j.cwd, session_file: "", resume: "", runner: "project", aide: process.pid };
      S.lines.set(j.id, t); note(t);
      S.jobs.set(j.id, { id: j.id, pack: j.pack, role: j.role, title: j.title, state: "run", model: "Stand-in", reply: "", steps: [] });
    },
    note: (id, text) => { const c = S.jobs.get(id); if (c) c.reply = text; },
    chat: (j, session) => { const t = S.lines.get(j.id); if (t) { Object.assign(t, { session, session_file: taskLog.sessionFile(j.cwd, session) }); note(t); } },
    tool: (j, name) => { const c = S.jobs.get(j.id); if (c) c.steps = [{ id: "now", title: /__look$/.test(name) ? "Looking at your screen" : /__recall$/.test(name) ? "Remembering" : /__browse$/.test(name) ? "Trying it in a browser" : /^(Edit|Write)$/.test(name) ? "Changing the project" : name, state: "run" }]; },
    end: (j, o) => {
      const c = S.jobs.get(j.id);
      if (c) Object.assign(c, { state: o.ok ? "done" : "fail", reply: o.text ?? "", steps: [] });
      const t = S.lines.get(j.id);
      if (t) note({ ...t, status: o.ok ? "done" : "failed", ms: Date.now() - Date.parse(t.at), summary: o.ok ? o.text || "It's done." : o.stopped ? "Stopped by the user." : "Stopped before the end.", ...(o.look ? { look: true } : {}) });
    },
  },
};

let stops: (() => void)[] = [];
function start() {
  stops.push(T.watch(say, 50, {
    speaking, sound, busy: () => S.held || S.working > 0, dress, hush,
    show: (l) => { S.line = l; S.voiced = false; },
    away: (on) => { S.away = on; },
  }));
  stops.push(T.watchJob(deps));
}
function stopEngine() {
  for (const f of stops) f();
  stops = [];
  T.cancel();
}

// ---------- what the shell does ----------
function keyFile(held: boolean) {
  S.held = held;
  if (held) { hush(); S.heard = ""; }
  // on the voice step Aide's Mac app notes the key; after it, Aide does (first-run-card.ts keyHeld)
  if (C.step()?.step === "voice") writeJson(me("first-run-key.json"), { held, at: now() }); else C.keyHeld(held);
}
const NORMAL = "That one is for the everyday Aide. This preview only plays the first run.";
function hear(text: string) {
  hush();
  S.heard = text;
  if (C.step() && C.keyOf(C.step()!) === "see/fish") { mkdirSync(DATA, { recursive: true }); writeJson(join(DATA, "said.json"), { fish: text }); } // shown again in Command Center
  const work = T.heard(text, deps);
  if (!work) { S.line = NORMAL; S.voiced = false; return; }
  S.working++;
  void work.catch((e) => console.log(`(first run: ${e?.message ?? e})`)).finally(() => { S.working--; });
}
const askKey = () => { const a = readJson(me("permissions-ask.json")); return a ? `${a.ask}:${a.at}` : ""; };
function allow(what: string, yes: boolean) {
  S.answered.add(askKey());
  const p = readJson(me("permissions.json")) ?? {};
  if (what === "files" || what === "github" || what.startsWith("folder:")) { void FJ.doAct({ do: "reach", id: what, text: yes ? "open" : "shut" }, T.jobDeps(deps)); return true; }
  if (what === "microphone" || what === "speech") p[what] = yes ? "authorized" : "denied";
  else if (what === "accessibility" || what === "screen") { p[what] = yes; if (what === "screen") p.screen_waits = p.reopen_box = false; }
  else return false;
  writeJson(me("permissions.json"), { ...p, at: now() });
  return true;
}
/** The Mac's "Quit & Reopen" box is up: the switch is on, and Aide has to start again (helper Perms.swift writes the same) */
function box() { const p = readJson(me("permissions.json")) ?? {}; if (p.screen) return false; writeJson(me("permissions.json"), { ...p, screen_waits: true, reopen_box: true, at: now() }); return true; }
/** The Mac's pop-up that would be up now: what was asked for and is not answered. */
function asking(): { what: string; at: string } | null {
  const a = readJson(me("permissions-ask.json")), p = readJson(me("permissions.json")) ?? {};
  if (!a || S.answered.has(askKey())) return null;
  if (REAL && /^(folder|choose):/.test(a.ask)) return null; // the real beta: folders and file windows are the Mac's own
  if (/^choose:/.test(a.ask)) return { what: a.ask, at: String(a.at) }; // in any phase: "Choose another" on the saved page too
  if (/^folder:/.test(a.ask) || a.ask === "github" && ["finding", "missing"].includes(FJ.jobNow()?.phase ?? "")) return ["finding", "missing"].includes(FJ.jobNow()?.phase ?? "") ? { what: a.ask, at: String(a.at) } : null;
  if (a.ask === "files" || a.ask === "github") return FJ.jobNow()?.phase === (a.ask === "files" ? "allow" : "connect") ? { what: a.ask, at: String(a.at) } : null;
  const open = a.ask === "microphone" || a.ask === "speech" ? p[a.ask] === "notDetermined" : (a.ask === "accessibility" || a.ask === "screen") && !p[a.ask];
  return open ? { what: a.ask, at: String(a.at) } : null;
}
const RUNNING = new Set(["reading", "working", "making", "opening", "filling"]);
const WEB = new Set(["opening", "signin", "filling", "ask", "ready", "sent"]); // the program's form is open in Aide's browser
/** The card's buttons are the engine's own (src/first-run-buttons.ts). Here as well: the stand-in form and the walk's tour */
const tourUp = () => S.cards.some((c: any) => c.hear?.tour);
const buttons = () => B.buttons({ tour: tourUp() });
function press(id: string): boolean {
  // Hear, Tour, Tell me and Skip on one example card: card:<what>:<role>
  if (id.startsWith("card:")) {
    const [, what, role] = id.split(":"), s = C.step();
    if (!s || !S.cards.some((c: any) => c.role === role && c.hear)) return false;
    const atFix = ["yours/t4", "yours/gone"].includes(C.keyOf(s));
    S.heardCards.set(role, what === "skip" ? "Skipped. It stays in the record." : "Report heard.");
    heardAlready();
    if (!atFix) return press(what); // the board's Tour step: the walk's own buttons
    if (what === "skip") return true;
    hush();
    if (what === "tour") { T.untell("yours/t1", "yours/t2", "yours/t4"); return C.move(C.keyOf(s), "yours/t1"); }
    say(what === "hear" ? T.LINES.coderReport : T.LINES.designerReport);
    return true;
  }
  const done = B.press(id, { deps, hear, quiet: hush, tour: tourUp() });
  if (done !== null) return done;
  if (id === "web:signin" || id === "web:submit") {
    if (FJ.jobNow()?.phase !== (id === "web:signin" ? "signin" : "ready")) return false;
    hush(); return SF.press(id.slice(4)); // the user's own press on the sample page: the engine notices by itself, as on a real site
  }
  if (id === "around") { if (!C.step() || C.keyOf(C.step()!) !== "start/pick") return false; hush(); T.untell("project/tree"); return C.move("start/pick", "project/tree"); }
  if (id === "tell") return T.tellMe(deps);
  const s = C.step();
  if (!s || s.step !== "yours" || !["tour", "skip"].includes(id)) return false;
  return C.move(C.keyOf(s), id === "skip" ? "start/pick" : "yours/t1");
}
/** Straight to "Which program first?": the sample project is picked and read, without the waits and the words */
async function toForm(things = false): Promise<boolean> {
  const pace = process.env.VS_FIRST_RUN_PACE, quick = setInterval(hush, 20), d = T.jobDeps(deps), at = async (p: string) => { for (let i = 0; i < 300 && FJ.jobNow()?.phase !== p; i++) await new Promise((r) => setTimeout(r, 40)); return FJ.jobNow()?.phase === p; };
  process.env.VS_FIRST_RUN_PACE = "0.01";
  try {
    void FJ.doAct({ do: "start", kind: "apply" }, d); if (!(await at("which"))) return false;
    if (things) { clearInterval(quick); hush(); void FJ.doAct({ do: "project", cwd: SAMPLE }, d); return await at("things"); }
    void FJ.doAct({ do: "project", cwd: SAMPLE }, d); if (!(await at("things"))) return false;
    void FJ.doAct({ do: "things", id: "all", text: "yes" }, d);
    for (let i = 0; i < 300 && FJ.jobNow()?.phase !== "latest"; i++) { const a = asking(); if (a) allow(a.what, true); await new Promise((r) => setTimeout(r, 30)); }
    void FJ.doAct({ do: "things", id: "all", text: "latest" }, d); if (!(await at("missing"))) return false;
    void FJ.doAct({ do: "things", id: "all", text: "skip" }, d);
    // the questions of the application material are left, then on to the programs
    for (let i = 0; i < 300 && !["material", "material-ready"].includes(FJ.jobNow()?.phase ?? ""); i++) await new Promise((r) => setTimeout(r, 40));
    if (FJ.jobNow()?.phase === "material") void FJ.doAct({ do: "material", id: FJ.jobNow()!.ask!.id, text: "skip the rest" }, d);
    if (!(await at("material-ready"))) return false;
    void FJ.doAct({ do: "answer", id: "ready", text: "choose" }, d); return await at("program");
  } finally { clearInterval(quick); if (pace === undefined) delete process.env.VS_FIRST_RUN_PACE; else process.env.VS_FIRST_RUN_PACE = pace; }
}
async function toAgents(): Promise<boolean> {
  const pace = process.env.VS_FIRST_RUN_PACE, quick = setInterval(hush, 20), d = T.jobDeps(deps), at = async (p: string) => { for (let i = 0; i < 300 && FJ.jobNow()?.phase !== p; i++) await new Promise((r) => setTimeout(r, 40)); return FJ.jobNow()?.phase === p; };
  process.env.VS_FIRST_RUN_PACE = "0.01";
  try {
    void FJ.doAct({ do: "start", kind: "fix" }, d); if (!(await at("which"))) return false;
    void FJ.doAct({ do: "project", cwd: SAMPLE }, d); if (!(await at("connect"))) return false;
    void FJ.doAct({ do: "reach", id: "github", text: "open" }, d); return await at("suggest");
  } finally { clearInterval(quick); if (pace === undefined) delete process.env.VS_FIRST_RUN_PACE; else process.env.VS_FIRST_RUN_PACE = pace; }
}
const BEATS: Record<string, [string, string?]> = { b1: ["project"], b2: ["change"], b3: ["start", "pick"], bfish: ["see", "fish"], bclose: ["see", "esc"] };
async function reset(last: boolean | string = false) {
  if (REAL) return; // nothing of the real beta is made again while it runs: a fresh start is a new start
  const name = C.step()?.name || "Sam"; // the name the user gave in the first steps stays
  stopEngine();
  await makeHome();
  if (typeof last === "string") {
    writeJson(me("permissions.json"), { accessibility: true, screen: true, microphone: "authorized", speech: "authorized", at: now() });
    writeJson(me("first-run.json"), { step: BEATS[last][0], view: BEATS[last][1], mark: "underline", name, started_at: now(), opened_at: now() });
    T.rememberName(name);
  } else if (last) toLastPage();
  served.clear();
  S = fresh();
  start();
}

function state() {
  const s = C.step(), place = s ? C.keyOf(s) : "done";
  // another job began, or the user went back to the picks: the page opened for the last one is over
  // ... and once the change is kept or taken back, the welcome page is in front again: the next buttons are there
  if (S.point && !S.point.asked && (S.point.job !== (FJ.jobNow()?.id ?? "") || ["next", "done", "failed"].includes(FJ.jobNow()?.phase ?? ""))) S.point = null;
  const job = FJ.jobNow();
  // a real form is in a window of its own: the walk's window then only says to look there
  const form = s?.step === "start" && job?.web && !job.told && job.program && WEB.has(job.phase) ? { ...job.web, phase: job.phase, name: job.program.name.replace(/ \(.*\)$/, ""), url: job.program.form_url ?? job.program.url ?? "", real: REAL,
    boxes: (job.form ?? []).map(({ id, label, long, answer, source, state }) => ({ id, label, long, answer, source, state })) } : null;
  return {
    form: form && { ...form, files: G.attached(job!) }, profile: !REAL && s?.step === "start" && job?.phase === "finding" && !!job.peek,
    // clip: the recording to play ("": none); ms: how long the line lasts
    line: S.line, voiced: S.voiced, clip: S.voiced ? clipOf(S.line) : "", ms: Math.round(S.ms), said: S.said, place, activity: S.activity, speaking: Date.now() < S.until, buttons: buttons(), point: S.point,
    // where Back goes from inside a start: "programs", "projects", "starts", or "" outside one
    back: s?.step === "start" && job?.kind ? FJ.backTo(job) : "",
    // beyond the agreed shape: what else the card stand-in needs
    heard: S.heard, why: S.why, pack: S.pack, cards: [...S.cards, ...S.jobs.values()], ask: asking(),
    site: siteNow(job),
    real: REAL, listening: S.held, away: S.away, job: job ? { kind: job.kind, phase: job.phase, skill: job.parts?.skill ?? "", program: job.program?.name ?? "" } : null, page: `http://127.0.0.1:${PORT}/welcome`,
  };
}

/** Stop and Continue: this server's clock, the Command Center server's, and a stand-in Claude Code at work */
function stopped(on: boolean) {
  if (REAL || on === CLK.on) return;
  if (on) CLK.hold(); else { mkdirSync(DATA, { recursive: true }); writeFileSync(join(DATA, "stopped-for"), String(CLK.gone() / 1000)); CLK.go(); }
  spawnSync("/usr/bin/pkill", [on ? "-STOP" : "-CONT", "-f", join(HERE, "claude-stand-in.mjs")]);
}
// ---------- the one server the browser talks to ----------
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".md": "text/plain",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".wav": "audio/wav", ".woff2": "font/woff2" };
const send = (res: ServerResponse, code: number, body: string | Buffer, type = "application/json") => {
  res.writeHead(code, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(body) }); // with its length: else a recording lasts "Infinity" in the browser
  res.end(body);
};
/** A file under dir, or false. Never outside it. */
function file(res: ServerResponse, dir: string, rel: string): boolean {
  const f = resolve(dir, rel);
  if (!f.startsWith(resolve(dir) + sep)) return false;
  try { if (!statSync(f).isFile() || !realpathSync(f).startsWith(realpathSync(dir) + sep)) return false; } catch { return false; }
  send(res, 200, readFileSync(f), TYPES[extname(f)] ?? "application/octet-stream");
  return true;
}
function proxy(req: IncomingMessage, res: ServerResponse) {
  const up = request({ host: "127.0.0.1", port: CC, method: req.method, path: req.url, headers: req.headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
  up.on("error", () => { if (!res.headersSent) send(res, 502, '{"error":"Command Center is not answering"}'); else res.end(); });
  res.on("close", () => up.destroy());
  req.pipe(up);
}
let OWNER = { id: "", at: 0, test: false };
const web = createServer((req, res) => {
  // only this Mac's own page: another site cannot reach it by pointing a name at 127.0.0.1
  if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host ?? "")) return send(res, 403, '{"error":"forbidden"}');
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`), path = decodeURIComponent(url.pathname);
  // one walk, one tab: another tab only looks, until its user says to go on there
  const tab = String(req.headers["x-tab"] ?? ""), test = /Headless/.test(String(req.headers["user-agent"] ?? "")); // a hidden test browser never keeps the page from a person
  if (tab && (path === "/state" || path === "/act")) {
    // a page loaded before this version only shows the notice; its button loads the new one. A person's tab keeps the walk while they look elsewhere
    if (req.headers["x-ver"] !== "2") { res.setHeader("X-Other", "1"); if (path === "/act") return send(res, 409, '{"ok":false}'); }
    else if (!OWNER.id || OWNER.id === tab || OWNER.test && Date.now() - OWNER.at > 6000 || req.headers["x-take"] || OWNER.test && !test) OWNER = { id: tab, at: Date.now(), test };
    else { res.setHeader("X-Other", "1"); if (path === "/act") return send(res, 409, '{"ok":false}'); }
  }
  if (req.method === "GET" && path === "/state") return send(res, 200, JSON.stringify(state()));
  if (req.method === "POST" && path === "/act") {
    if (!String(req.headers["content-type"]).startsWith("application/json")) return send(res, 403, '{"error":"forbidden"}');
    let body = "";
    req.on("data", (d) => { body += d; if (body.length > (body.startsWith('{"picture":') ? 3_000_000 : 10_000)) req.destroy(); });
    req.on("end", async () => {
      let b: any;
      try { b = JSON.parse(body); } catch { return send(res, 400, '{"error":"not JSON"}'); }
      if (b?.jump || b?.button || b?.reset) { const l = JSON.stringify([new Date().toLocaleTimeString("en-GB"), b, req.headers["user-agent"]?.replace(/^.*(Chrome\/)/, "$1") ?? "", req.socket.remotePort]); console.log(l); }
      let ok = true;
      // the jumps and the pretend file window belong to the sample walk
      if (REAL && (b?.reset || b?.jump && b.jump !== "picks" || "chosen" in (b ?? {}) || "stopped" in (b ?? {}))) return send(res, 400, '{"ok":false}');
      if (typeof b?.picture === "string") { ok = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(b.picture); if (ok) PICTURE = b.picture.split(",")[1]; }
      else if (typeof b?.stopped === "boolean") stopped(b.stopped);
      else if (b?.correct) { ok = !REAL; if (ok) await FJ.doAct({ do: "correct", id: String(b.correct.id), text: String(b.correct.text ?? "").slice(0, 4000) }, T.jobDeps(deps)); }
      else if (b?.back) { ok = C.step()?.step === "start"; if (ok) { hush(); await FJ.doAct({ do: "back" }, T.jobDeps(deps)); } }
      else if (b?.open) ok = C.move("see/back", "see/ready");
      else if (b?.esc) { hush(); ok = C.move("see/esc", "see/back"); }
      else if (b?.key === "down" || b?.key === "up") keyFile(b.key === "down");
      else if (typeof b?.say === "string" && b.say.trim()) hear(b.say.trim().slice(0, 500));
      else if (b?.voice === "none") shellSpeaks = false; // the voice is switched off: no sound to wait for
      else if (b?.voice === "on" || b?.voice === "off") sounds(b.voice === "on", String(b.line ?? ""));
      else if (typeof b?.allow === "string") ok = allow(b.allow, true);
      else if (b?.box) ok = box();
      else if (typeof b?.deny === "string") ok = allow(b.deny, false);
      else if (typeof b?.button === "string") ok = press(b.button);
      else if (b?.reset) await reset();
      else if (b?.jump === "start") await reset(true);
      else if (b?.jump === "picks") { ok = C.step()?.step === "start"; if (ok) { hush(); await FJ.doAct({ do: "again" }, T.jobDeps(deps)); } }
      else if (b?.jump === "bagents") { await reset("b3"); ok = await toAgents(); }
      else if (b?.jump === "bthings") { await reset("b3"); ok = await toForm(true); }
      else if (typeof b?.chosen === "string") { S.answered.add(askKey()); ok = FJ.jobNow()?.kind === "apply"; if (ok && b.path) { hush(); void FJ.doAct({ do: "things", id: b.chosen, text: String(b.path) }, T.jobDeps(deps)); } }
      else if (b?.jump === "bform") { await reset("b3"); ok = await toForm(); }
      else if (b?.jump === "b0") await reset();
      else if (typeof b?.jump === "string" && BEATS[b.jump]) await reset(b.jump);
      else ok = false;
      send(res, ok ? 200 : 400, JSON.stringify({ ok }));
    });
    return;
  }
  if (req.method === "GET" && path === "/" && /^(\?tools=1)?$/.test(url.search)) { stopped(false); // a reload never opens on a stopped walk
    try { send(res, 200, readFileSync(join(HERE, "shell.html"), "utf8").replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<script>window.AIDE_REAL=${REAL};window.AIDE_DAILY=${REAL && existsSync(join(HOME, "Applications", "Aide.app"))};window.AIDE_HELD=${JSON.stringify(HELD && !CONTINUE ? HELD_LINE[HELD] : "")}</script>`), "text/html"); }
    catch { send(res, 500, "shell.html is missing", "text/plain"); } return; }
  const spoken = /^\/voice\/([0-9a-f]{1,8}\.wav)$/.exec(path);
  if (req.method === "GET" && path.startsWith("/voice/")) { if (!VOICE || !spoken || !file(res, VOICE, spoken[1])) send(res, 404, '{"error":"no recording"}'); return; }
  if (REAL && /^\/(sample|proj)\//.test(path)) return send(res, 404, '{"error":"not found"}');
  if (!REAL && path.startsWith("/sample-form/") && SF.handle(req, res)) return;
  if (req.method === "GET" && path.startsWith("/sample/")) { if (!file(res, SAMPLE, path.slice(8) || "index.html")) send(res, 404, '{"error":"not found"}'); return; }
  if (req.method === "GET" && path.startsWith("/proj/")) { if (!file(res, join(HOME, "projects"), path.slice(6))) send(res, 404, '{"error":"not found"}'); return; }
  const made = /^\/made\/(made\d+)\/(.*)$/.exec(path);
  if (req.method === "GET" && made) { if (!served.has(made[1]) || made[2].split("/").some((p) => p.startsWith(".")) || !file(res, served.get(made[1])!, made[2])) send(res, 404, '{"error":"not found"}'); return; }
  // the shell's own files (its pictures and scripts), never this program or the stand-in
  if (req.method === "GET" && /^\/[\w./-]+$/.test(path) && !/\.(mts|mjs)$/.test(path) && file(res, HERE, path.slice(1))) return;
  proxy(req, res);
});

// ---------- the user's own project, on its own localhost address (not Aide's page, not Command Center) ----------
let SITE = 0, SITEDIR = SAMPLE;
/** Where the continued project runs, and the changed words while Aide asks to keep them */
function siteNow(job: any) {
  if (!SITE || job?.kind !== "fix" || !job.project?.cwd || !["working", "look", "next"].includes(job.phase)) return null;
  SITEDIR = job.project.cwd;
  let at = 0;
  for (const f of ["index.html", "app.js", "recipes.js"]) try { at = Math.max(at, statSync(join(SITEDIR, f)).mtimeMs); } catch {}
  if (!at) return null; // no web page in this project
  return { url: `http://localhost:${SITE}/`, name: job.project.name, v: Math.round(at), show: job.phase === "look", text: job.phase === "look" ? job.change?.text ?? "" : "" };
}
/** Only in this walk: the changed words are outlined, as Aide's pointer does on the real Mac */
const POINT = `<script>addEventListener("load",()=>{if(parent!==window)parent.postMessage("aide-site-here","*")});(()=>{const t=new URLSearchParams(location.search).get("aide");if(!t)return;
// the words as words: "5 min" is not marked inside "25 min"
const inWord=c=>/[A-Za-z0-9]/.test(c||"");
const find=(n)=>{for(let i=n.data.indexOf(t);i>=0;i=n.data.indexOf(t,i+1))if(!(inWord(t[0])&&inWord(n.data[i-1]))&&!(inWord(t[t.length-1])&&inWord(n.data[i+t.length])))return i;return -1};
// drawn again after every change of the page: when the words are gone (a search hid them), so is the outline
const draw=()=>{document.getElementById("aide-point")?.remove();const w=document.createTreeWalker(document.body,4);for(let n=w.nextNode();n;n=w.nextNode()){const i=find(n);if(i<0||n.parentElement.closest("script,style"))continue;const g=document.createRange();g.setStart(n,i);g.setEnd(n,i+t.length);const r=g.getBoundingClientRect();if(!r.width)continue;const d=document.createElement("div");d.id="aide-point";d.style.cssText="position:absolute;pointer-events:none;border:2px solid #171717;border-radius:8px;box-shadow:0 0 0 4px #fff,0 0 0 3000px rgba(12,12,12,.3);left:"+(r.left+scrollX-6)+"px;top:"+(r.top+scrollY-6)+"px;width:"+(r.width+12)+"px;height:"+(r.height+12)+"px";document.body.append(d);break}};
let due=0;const soon=()=>{clearTimeout(due);due=setTimeout(()=>{seen.disconnect();draw();watch()},60)};
const seen=new MutationObserver(soon),watch=()=>seen.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});
addEventListener("load",()=>{draw();watch()});addEventListener("resize",soon);addEventListener("input",soon,true)})()</script>`;
const site = createServer((req, res) => {
  if (![`127.0.0.1:${SITE}`, `localhost:${SITE}`].includes(req.headers.host ?? "")) return send(res, 403, "forbidden", "text/plain");
  const path = decodeURIComponent(new URL(req.url ?? "/", `http://localhost:${SITE}`).pathname).slice(1) || "index.html";
  const f = resolve(SITEDIR, path);
  if (!SITEDIR || req.method !== "GET" || !f.startsWith(resolve(SITEDIR) + sep) || path.split("/").some((p) => p.startsWith("."))) return send(res, 404, "not found", "text/plain");
  if (extname(f) === ".html" && existsSync(f) && realpathSync(f).startsWith(realpathSync(SITEDIR) + sep)) return send(res, 200, readFileSync(f, "utf8") + POINT, "text/html");
  if (!file(res, SITEDIR, path)) send(res, 404, "not found", "text/plain");
});
for (const p of [3000, 3001, 3002, 3003, 0]) {
  // a port another program uses on either loopback address is left alone, so "localhost" can only be this page
  if (p && (await new Promise<boolean>((done) => { const s = tcp(); s.once("error", () => done(true)); s.listen(p, "::1", () => s.close(() => done(false))); }))) continue;
  const up = await new Promise<boolean>((done) => { const no = () => done(false); site.once("error", no); site.listen(p, "127.0.0.1", () => { site.off("error", no); done(true); }); });
  if (up) { SITE = (site.address() as any).port; break; }
}

// ---------- start and stop ----------
let ended = false;
/** Aide's own browsers, if a step started one: the form's (its profile is in the beta's folder) and the one LinkedIn is read in */
async function closeBrowsers() {
  await (await import("../../src/first-job-form-browser.ts")).closeBrowser();
  (await import("../../src/first-job-linkedin.ts")).closeOwn();
  const port = process.env.VS_CDP_PORT;
  if (!REAL || !port) return;
  const v: any = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise<void>((done) => { ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Browser.close" })); ws.onclose = ws.onerror = () => done(); });
}
async function end(code = 0) {
  if (ended) return;
  ended = true;
  // closing stops a running job: the next start still goes on here and shows what became of it
  if (REAL && ROOT) try { const why = waiting(ROOT); if (why) writeJson(join(ROOT, "held.json"), { why }); } catch {}
  try { stopEngine(); } catch {}
  await Promise.race([closeBrowsers().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
  try { server?.kill("SIGTERM"); } catch {}
  server = null;
  cleanUp();
  process.exit(code);
}
process.on("SIGINT", () => end());
process.on("SIGTERM", () => end());
if (KEEP) { process.on("SIGHUP", () => {}); for (const s of [process.stdout, process.stderr]) s.on("error", () => {}); }
else process.on("SIGHUP", () => end());
process.on("exit", () => { try { server?.kill(); cleanUp(); } catch {} });
/** The throwaway home goes; the beta's folder stays (it is emptied at the next fresh start) */
function cleanUp() {
  try { if (REAL) { if (JSON.parse(readFileSync(join(ROOT, "running.json"), "utf8")).pid === process.pid) rmSync(join(ROOT, "running.json"), { force: true }); } else rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}

for (let i = 0; ; i++) {
  try { await fetch(`http://127.0.0.1:${CC}/api/firstrun`); break; } catch { if (i > 100) { console.log("The Command Center server did not start."); end(1); } await new Promise((r) => setTimeout(r, 100)); }
}
web.on("error", (e: any) => { console.log(e.code === "EADDRINUSE" ? `Port ${PORT || WANT} is taken. Start again with another --port.` : e.message); end(1); });
web.listen(PORT || WANT, "127.0.0.1", () => { // PORT: the page that waited for Claude Code goes on at the same address
  PORT = (web.address() as any).port;
  if (!REAL) process.env.VS_FORM_URL = SF.formUrl(PORT);
  start();
  const url = `http://127.0.0.1:${PORT}/`;
  if (REAL) { writeFileSync(join(ROOT, "running.json"), JSON.stringify({ pid: process.pid, port: PORT })); tell(`Aide beta is ready: ${url}`); }
  else console.log(`Aide first-run preview: ${url}  (stop with Ctrl-C)`);
  if (!PAGE_OPENED) openPage(url);
});
