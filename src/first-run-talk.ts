// First run, Aide's side (first-version spec 3, 5, 8.5, 8.6; overnight job J5): what Aide says out loud and does while the
// user walks the welcome page in Command Center (command-center cc/welcome.html keeps the step in <Aide home>/me/first-run.json).
//
//   welcome → projects → ask → see → done      (the page moves the step; the card lines are src/first-run-card.ts)
//
// The path comes from the project switches: the page writes path "scratch" (all off, or no folder) or "continue" (one on).
//   A, scratch:  "What do you want to build?" → a new folder under ~/Aide Projects, Claude Code builds a first page there,
//                and Aide opens it in a background tab of its own Chrome (never the user's browser).
//   B, continue: Aide reads the git history of the project used most recently and says what happened lately; "What do you
//                want to do?" → the task runs in that project's Claude Code chat (a fork of the latest one: the user's own
//                chat file is never changed, spec 8.6). Anything that leaves the Mac is blocked and asked first.
// Every task writes one journal line (the page shows it beside the card). "Where were we?" before the first run ends is
// answered by a brand-new Claude Code process that gets only those journal lines: the memory proof (spec 3 step 6).
//
// Aide's own talk state is a separate file, me/first-run-talk.json, so the page's file stays the page's. Nothing here runs
// on a home where the first run is over or never was (first-run-card.ts `step()` is null and there is no talk file).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AIDE_HOME, journal, meDir } from "./aide-paths.js";
import { isOff, onFolders } from "./claude-projects.js";
import * as UP from "./user-projects.js";
import * as PW from "./project-work.js";
import { advance, lineOf, resumeAfterRestart, stateFile, step as pageStep } from "./first-run-card.js";

export const talkFile = () => join(meDir(), "first-run-talk.json");
export type Task = { at: string; path: Path; asked: string; project: string; cwd: string; session?: string; did: string; ok?: boolean; preview?: string; asks?: boolean };
/** The one step that leaves the Mac, waiting for the user's plain yes (Aide runs it, not Claude Code) */
export type Pending = { cwd: string; args: string[]; where: string; at: string; asked: string; project: string; /** the worker, for a send of a later request (src/project-work.ts) */ role?: string };
type Talk = { greeted?: string; told?: string[]; tasks: Task[]; sessions?: Record<string, string>; pending?: Pending | null; proved?: string };
export type Path = "scratch" | "continue";

const readJson = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
export const talk = (): Talk => ({ tasks: [], ...readJson<Partial<Talk>>(talkFile(), {}) }) as Talk;
function save(t: Talk) {
  mkdirSync(meDir(), { recursive: true });
  writeFileSync(talkFile() + ".tmp", JSON.stringify(t, null, 2) + "\n");
  renameSync(talkFile() + ".tmp", talkFile());
}
const pageState = (): { step?: string; path?: string } => readJson(stateFile(), {});

/** The welcome page's step as Aide sees it, "done" included (first-run-card.ts `step()` hides done). null: no first run. */
export function stage(): string | null {
  const s = pageStep();
  if (s) return s.step;
  return existsSync(stateFile()) && existsSync(talkFile()) ? "done" : null;
}

/** The view the page follows inside a step (Programs, Shortlist, Answers on the Fundraising step), or "". */
export const viewNow = () => String(pageStep()?.view ?? "");
/** The steps where the user's words start the first real task (the 13-step flow's last step; "ask" is the flow before it). */
const talkStage = (s: string | null) => s === "ask" || s === "yours";

/** Which path the user chose with the switches. The page decides it when it moves to "ask"; before that, the switches do. */
export function pathNow(): Path {
  const p = pageState().path;
  if (p === "scratch" || p === "continue") return p;
  return onFolders(AIDE_HOME()).length ? "continue" : "scratch";
}

/** Path B's project until the user names one: the folder the user kept on that was used most recently. */
export const project = () => UP.folders()[0] ?? null;

// ---------------------------------------------------------------- spoken lines (spec 5, adjusted to the two paths)

// Without Apple's developer tools, /usr/bin/git only makes macOS ask to install them: then there is no history to read.
let tools: boolean | null = null;
export const hasGit = () => (tools ??= spawnSync("xcode-select", ["-p"], { timeout: 5000 }).status === 0);
const git = (cwd: string, args: string[]) => hasGit() ? spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 5000 }) : { status: 1, stdout: "" };
/** The project's recent history as Claude Code's own record has it: subject and how long ago, newest first. */
export function history(cwd: string, n = 12): { what: string; when: string }[] {
  const r = git(cwd, ["log", `-${n}`, "--no-merges", "--format=%s%x1f%ar"]);
  return r.status === 0 ? String(r.stdout).trim().split("\n").filter(Boolean).map((l) => { const [what, when] = l.split("\x1f"); return { what, when }; }) : [];
}
const LATELY_SYSTEM = [
  "You sum up what happened lately in a software project, for a person who is not a programmer, to be read aloud.",
  "You get the project's recent saved changes, newest first. Answer with one or two short plain-English sentences about what the work was about and roughly when.",
  "Do not read the change notes word for word, and do not use file names, code, hashes or words like commit, merge, branch, refactor, repo or git.",
].join("\n");
/** What happened lately in a project, summed up in plain English (a fresh Claude Code call with no tools; when it cannot
 *  answer, a plain count from code). Never the change notes read out word for word. */
export async function lately(cwd: string, name: string): Promise<string> {
  const h = history(cwd);
  if (!h.length) return `I don't see any saved history in your ${name} project yet, so I'll start from its files.`;
  const r = await run({ path: "continue", cwd, name, fresh: true, prompt: `Project: ${name}\n[recent saved changes]\n${h.map((x) => `- ${x.what} (${x.when})`).join("\n")}`,
    args: ["-p", "--output-format", "json", "--model", process.env.VS_FIRST_RUN_RECALL_MODEL ?? "haiku", "--system-prompt", LATELY_SYSTEM,
      "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"] }, 60_000, false);
  const said = r.ok ? spoken(r.text) : "";
  if (said && !JARGON.test(said)) return said;
  return `Your ${name} project has ${h.length === 12 ? "a lot of" : h.length} saved change${h.length === 1 ? "" : "s"} lately, the newest one ${h[0].when}.`;
}
/** Words a first-time listener should not hear (a summary that uses them falls back to the plain count) */
export const JARGON = /\b(commit(s|ted)?|merge[ds]?|branch(es)?|refactor\w*|repo(sitory)?|git|PR|diff|HEAD|sandbox|stderr|exit code)\b/i;

export const LINES = {
  scratchHi: "Hi, I'm Aide. I don't know anything about you yet, and that's fine. What do you want to build? Hold the right Command key and tell me.",
  continueAsk: "What do you want to do in it? Hold the right Command key and tell me.",
  startA: (what: string) => `Okay. I'm asking Claude Code to build ${what} in a new project folder. This usually takes a minute or two, and I'll tell you when it's ready.`,
  startB: (name: string) => `Okay. I'm doing that in your ${name} project with Claude Code. This can take a few minutes, and I'll tell you when it's done.`,
  previewA: "I opened it in a tab of my own Chrome window, so your tabs stay yours.",
  noPreviewA: "I couldn't find a page to show yet, but the project folder is there.",
  askOut: (where: string, local = false) => local
    ? `That would copy your saved changes to ${where}. I only do that with your yes. Say yes, and I'll copy just that. Anything else, and I won't.`
    : `That would send your saved changes to ${where}. It leaves this Mac, so it waits for you. Say yes, and I'll send just that. Anything else, and I won't.`,
  cannotOut: "The last step would leave this Mac, and I don't do that kind of step for you yet. You can do it yourself later.",
  notSaved: "I couldn't save those changes cleanly next to your own unsaved work, so I won't send anything. You can send it yourself later.",
  yesStart: "Okay, doing that one step now.",
  yesDone: (where: string) => `Done. Your saved changes are now in ${where}.`,
  yesFailed: "That step didn't go through. Nothing else was changed, and it's in my journal.",
  noDone: "Okay, I won't. Nothing left this Mac.",
  stopped: "Okay, I stopped it. It's in my journal as not finished.",
  next: "That's in my journal now. You can open Command Center from the welcome page, and your journal is there.",
  back: "I'm back.",
  fresh: "Now I'll start a fresh session, like a new Claude Code chat. Ask me: where were we?",
  freshCard: "New session. I only have my journal now.",
  end: "That's the point: tell me what you want, anywhere, and I'll remember it next time. Your journal is in Command Center, and only on this Mac.",
  failed: (name: string) => `Claude Code stopped before it finished the ${name} task. I wrote that down in my journal. You can say it again.`,
  noClaude: "I can't start Claude Code on this Mac. Open Terminal once, type claude, and log in. Then say it again.",
};

/** The line Aide says out loud when the page reaches a step, once per step (null: nothing to say). */
export async function lineFor(s: string | null, t = talk()): Promise<string | null> {
  if (s === "ask") {
    if (pathNow() === "scratch") return LINES.scratchHi;
    const p = project();
    if (!p) return LINES.scratchHi;
    return `Hi, I'm Aide. Here's what happened lately in your ${p.name} project. ${await lately(p.cwd, p.name)} ${LINES.continueAsk}`;
  }
  if (s === "done" && t.tasks.length && !t.proved) return LINES.fresh;
  // the 13 steps: each says its own line (cc/firstrun-steps.json), once; inside a step, the line of the view the page follows
  if (s && s !== "done") return (s === "tour" && pageStep()?.say) || lineOf(s, viewNow());
  return null;
}

/** Watches the page; says each step's line once (kept in the talk file so a restart does not say it again). Stops when
 *  the first run is over and proved, or at once on a home that never had one. */
export function watch(speak: (line: string) => void, everyMs = 2000): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const s = stage();
    if (!s) return clearInterval(timer);
    const t = talk();
    if (s === "done" && (t.proved || !t.tasks.length)) return clearInterval(timer);
    // after "Restart Aide" on the see step: the page has moved on by itself (src/first-run-card.ts); say so first
    resumeAfterRestart();
    const back = pageState() as { back_at?: string };
    if (back.back_at && !(t.told ?? []).includes(`back/${back.back_at}`)) {
      save({ ...t, told: [...(t.told ?? []), `back/${back.back_at}` ] });
      return speak(LINES.back);
    }
    const key = s === "ask" ? `ask/${pathNow()}` : `${s}/${s === "ask" ? "" : viewNow()}`;
    if ((t.told ?? []).includes(key)) return;
    busy = true;
    save({ ...t, told: [...(t.told ?? []), key] });
    try { const l = await lineFor(s, t); if (l) speak(l); } finally { busy = false; }
  };
  const timer = setInterval(() => void tick(), everyMs);
  void tick();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------- routing

const RECALL = /\b(where (were|are) we|what did (we|i) (just )?(do|ask)|what (were|was) we doing|what have we done|pick up where)\b/i;
export const isRecall = (text: string) => RECALL.test(text);
// The answer to the one question that unblocks something: a plain yes, said as the first word, with no "no", "not", "wait"
// or "but" after it ("Yes please" and "Yes, push it" count; "yes but do not push", "okay", "yesterday …" do not).
const NEG = /\b(no|not|don'?t|do not|never|wait|later|stop|cancel|but|instead|yet)\b/i;
// Only the whole answer: "yes", "yes please", "yes, push it", "sure, go ahead", "do it". Anything more ("Yes, what's the
// weather?", "Sure, what did you say?", "Yes? What was that?", "Go ahead and tell me the time") is not a yes.
const YES_WORD = "(yes|yeah|yep|yup|sure|ok(ay)? (go ahead|do it)|go ahead|do it)";
const YES_TAIL = "(please|thanks|thank you|go ahead|do it|push it|send it|send them|do that|go for it|that's fine|please do)";
const BARE_YES = new RegExp(`^${YES_WORD}([ ,]+${YES_TAIL}){0,2}$`, "i");
export const isYes = (text: string) => { const t = text.trim().replace(/[.!]+$/, "").replace(/\s+/g, " "); return t.length <= 40 && BARE_YES.test(t) && !NEG.test(t); };
export const isNo = (text: string) => /^\s*(no|nope|nah|not (now|yet)|don'?t|do not|cancel|stop|later|wait)\b/i.test(text) && text.trim().length <= 40;
/** How long the outward question waits for its yes (after that, or after any other words, it is gone) */
const ASK_MS = () => Number(process.env.VS_FIRST_RUN_ASK_MS ?? 10 * 60_000);

let current: { child: import("node:child_process").ChildProcess; stopped: boolean } | null = null;
/** A first-run task is running now (words said meanwhile go to the normal Aide). */
export const running = () => !!current || choosing;
/** the project and the worker of a first-run task are being chosen */
let choosing = false;
/** "Stop": ends the running first-run task. true when there was one. */
/** "Stop", "cancel", "stop it" and the box's Stop button (coworker.ts stopAll, which catches those words before route()
 *  sees them): ends the running task and closes a waiting send question, so a later "yes" sends nothing. true when there
 *  was either. */
export function cancel(): boolean {
  let did = choosing;
  PW.halt();
  try { if (UP.state().choice) { UP.patch({ choice: null }); did = true; } } catch {}
  if (current) {
    current.stopped = true;
    try { current.child.kill("SIGTERM"); } catch {}
    did = true;
  }
  try { const t = talk(); if (t.pending) { save({ ...t, pending: null }); did = true; } } catch {}
  return did;
}

/** What the first run does with these words, or null when the normal Aide takes them. */
export function route(text: string): { kind: "recall" } | { kind: "task"; path: Path } | { kind: "yes" } | { kind: "no" } | { kind: "advance" } | null {
  const send = sendAnswer(text);
  if (send) return send;
  const s = stage();
  if (!s) return null;
  // the "Let's apply" step of the example run: saying it is the same as pressing Next (nothing is sent anywhere)
  if (s === "apply" && /\bapply\b/i.test(text) && text.trim().length <= 60) return { kind: "advance" };
  if (talk().proved) return null;
  if (running()) return null;
  const t = talk();
  if (isRecall(text) && t.tasks.length) return { kind: "recall" };
  // the first run's own task is the first one only: after one that finished, Aide is the normal Aide
  if (talkStage(s) && !t.tasks.some((x) => x.ok)) return { kind: "task", path: pathNow() };
  return null;
}
/** The waiting send question and these words: a yes, a no, or neither (then the question is over). It holds in the first run
 *  and after it: the later requests' sends wait here too (src/project-work.ts). */
function sendAnswer(text: string): { kind: "yes" } | { kind: "no" } | null {
  const t = talk();
  if (t.pending) {
    const live = Date.now() - Date.parse(t.pending.at) < ASK_MS();
    if (live && isYes(text)) return { kind: "yes" };
    if (live && isNo(text)) return { kind: "no" };
    // the question is over: it timed out, or the user moved on to something else (those words go where they would anyway)
    save({ ...t, pending: null });
  }
  return null;
}
/** A send that now waits for the user's plain yes. */
export const waitForYes = (pending: Pending) => save({ ...talk(), pending });

/** A folder name from what the user asked: "build me a bakery website" → "bakery-website". Never one that exists. */
export function folderFor(text: string, root = newRoot()): string {
  const words = text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(can you|could you|please|i want( you)?( to)?|i'd like( you)?( to)?|let's|build|make|create|write|start|me|us|for|a|an|the|some|new|simple|small|little|my|to|that|which|with)\b/g, " ")
    .trim().split(/\s+/).filter(Boolean).slice(0, 4);
  const base = words.join("-") || "first-project";
  let name = base;
  for (let i = 2; existsSync(join(root, name)); i++) name = `${base}-${i}`;
  return join(root, name);
}
export const newRoot = () => resolve((process.env.VS_NEW_PROJECTS_DIR ?? join(homedir(), "Aide Projects")).replace(/^~(?=\/|$)/, homedir()));

// What keeps everything on the Mac (spec 3: "it asks before anything is sent"). No list of allowed commands of our own:
//   1. Claude Code's sandbox, on, with no network and no way out of it: every Bash command and everything it starts (node,
//      python, npm, git hooks) runs inside it. Nothing reaches the network, whatever the command is dressed up as, and its
//      writes stay in the project folder and the per-user temp folder.
//   2. Every remote the project already has that is a folder on this Mac (not network, so rule 1 does not cover it) is
//      added to the sandbox's denyWrite: a push there fails too, however it is started (env -u, node, python …).
//   3. a PreToolUse hook (first-run-gate.mjs, the same kind as cc/sidedoor.mjs) turns down web and connector tools and any
//      request to leave the sandbox, and tells Claude Code to stop and name the push it wants.
//   (git's pushInsteadOf in the environment is one more stop for a plain push; it is not what the safety rests on.)
// After the user's yes, Aide does that one push itself, outside Claude Code, as git with fixed arguments (runYes): no shell.
export const GATE = fileURLToPath(new URL("./first-run-gate.mjs", import.meta.url));
export const SANDBOX = { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, network: { allowedDomains: [] as string[] } };
/** Remotes of a project that are folders on this Mac (a push there does not need the network). */
export function localRemotes(cwd: string): string[] {
  const r = git(cwd, ["remote", "-v"]);
  if (r.status !== 0) return [];
  const out = new Set<string>();
  for (const l of String(r.stdout).split("\n")) {
    const u = l.split(/\s+/)[1];
    if (!u) continue;
    const f = u.startsWith("file://") ? decodeURIComponent(u.slice(7)) : /^[a-z][a-z0-9+.-]*:\/\//i.test(u) || /^[^/]+@[^/:]+:/.test(u) ? "" : u;
    if (!f) continue;
    const abs = resolve(cwd, f.replace(/^~(?=\/|$)/, homedir()));
    out.add(abs);
    try { out.add(realpathSync(abs)); } catch {}
  }
  return [...out];
}
export const settingsArg = (cwd: string) => JSON.stringify({
  sandbox: { ...SANDBOX, filesystem: { denyWrite: localRemotes(cwd) } },
  permissions: { blockWritesOutsideWorkingDirectories: true },
  hooks: { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: `"${process.execPath}" "${GATE}"`, timeout: 10 }] }] } });
export const NO_PUSH_ENV = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "url.aide-asks-first://.pushInsteadOf", GIT_CONFIG_VALUE_0: "" };
export const RULES = [
  "You are Claude Code, started by Aide, a voice partner. The user spoke this request out loud and will hear your last message read aloud.",
  "Do the work on this Mac only. Nothing may leave this Mac without the user's yes. The one step Aide can do after a yes is sending saved changes with git push. If the task needs that, do everything up to it, save your work, then stop: end with one short plain-English question asking for a yes, and print `OUTWARD: git push <remote> <branch>` on the very last line. Aide does that push itself after the yes. Anything else that would leave the Mac (pull request, deploy, publish, upload, message): do not do it and do not ask; say in one sentence that the user can do it later. Do not try another way.",
  "Some commands are blocked on purpose. Never ask the user to change any setting to allow them, and do not mention them; work around them on this Mac or leave that part.",
  "End with two or three short plain-English sentences a non-programmer understands: what you did and where it is. No file paths, commands or code in those sentences.",
].join("\n");
const SCRATCH = [
  "This folder is new: it is the user's new project. Aide already made it a git repository and saves the first version itself after you finish, so do not run git init or git commit.",
  "Build a first version that opens straight in a web browser with no install step (an index.html, with css and js beside it; there is no network).",
  "On the very last line print `PREVIEW: <file name or http://localhost url to open>`.",
].join("\n");

export type Plan = { path: Path; cwd: string; name: string; args: string[]; prompt: string; fresh: boolean };

/** How path A's task runs: a new folder of its own, which chat, which tools. (Path B's: project-work.ts workerPlan.) */
export function plan(text: string, path: Path = "scratch", o: { resume?: string } = {}): Plan {
  const t = talk();
  const last = t.tasks.filter((x) => x.path === "scratch").slice(-1)[0];
  // a second "build" in the same first run goes on in the project the first one made
  const again = last && existsSync(last.cwd), cwd = again ? last.cwd : folderFor(text), name = again ? last.project : basename(cwd);
  if (!again) mkdirSync(cwd, { recursive: true });
  const mine = o.resume ?? t.sessions?.[cwd], resumeArgs = mine ? ["--resume", mine] : [];
  const args = ["-p", "--output-format", "json", "--permission-mode", "acceptEdits", "--settings", settingsArg(cwd), "--strict-mcp-config",
    "--append-system-prompt", `${RULES}\n${SCRATCH}`, ...resumeArgs];
  return { path, cwd, name, args, prompt: text, fresh: !resumeArgs.length };
}

export type Ran = { ok: boolean; text: string; session?: string; error?: string; stopped?: boolean };
/** Runs Claude Code once for a plan (VS_CLAUDE is the claude program: tests put a stand-in there). */
export function run(p: Plan, timeoutMs = Number(process.env.VS_FIRST_RUN_TIMEOUT_MS ?? 15 * 60_000), track = true,
  on: { child?: (c: import("node:child_process").ChildProcess) => void; line?: (l: string) => void } = {}): Promise<Ran> {
  const bin = process.env.VS_CLAUDE ?? "claude";
  return new Promise((done) => {
    let out = "", err = "";
    let c: import("node:child_process").ChildProcess;
    try { c = spawn(bin, p.args, { cwd: p.cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...NO_PUSH_ENV, CLAUDE_CODE_ENTRYPOINT: "aide" } }); }
    catch (e: any) { return done({ ok: false, text: "", error: String(e?.message ?? e) }); }
    const me = { child: c, stopped: false };
    if (track) current = me;
    on.child?.(c);
    const timer = setTimeout(() => c.kill("SIGTERM"), timeoutMs);
    c.stdout!.setEncoding("utf8");
    let part = "";
    c.stdout!.on("data", (d) => {
      if (!on.line) { out += d; return; }
      const ls = (part + d).split("\n"); part = ls.pop()!;
      for (const l of ls) if (l.trim()) { out = l; on.line(l); } // of a stream only the last line (the result) is kept
      if (part) out = part;
    });
    c.stderr!.on("data", (d) => (err += d));
    c.on("error", (e) => { clearTimeout(timer); if (current === me) current = null; done({ ok: false, text: "", error: String(e.message) }); });
    c.on("close", (code) => {
      clearTimeout(timer);
      if (current === me) current = null;
      if (me.stopped) return done({ ok: false, text: "", stopped: true, error: "stopped by the user" });
      let r: any = null;
      for (const l of out.trim().split("\n").reverse()) { try { r = JSON.parse(l); break; } catch {} }
      if (r && typeof r.result === "string" && !r.is_error && code === 0) return done({ ok: true, text: r.result.trim(), session: r.session_id });
      done({ ok: false, text: "", session: r?.session_id, error: String(r?.result ?? "") || err.trim().slice(-300) || `exit ${code}` });
    });
    c.stdin!.on("error", () => {});
    c.stdin!.end(p.prompt);
  });
}

/** Where Path A's first page is: the PREVIEW line, else an index.html in the folder. */
export function previewOf(text: string, cwd: string): string | null {
  const m = /^\s*PREVIEW:\s*(\S.*?)\s*$/im.exec(text);
  const v = m?.[1]?.replace(/^`|`$/g, "");
  if (v && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\b/.test(v)) return v;
  const f = v ? (isAbsolute(v) ? v : join(cwd, v)) : "";
  if (f && f.startsWith(cwd) && existsSync(f)) return pathToFileURL(f).href;
  for (const n of ["index.html", "public/index.html", "dist/index.html"]) if (existsSync(join(cwd, n))) return pathToFileURL(join(cwd, n)).href;
  try { const h = readdirSync(cwd).find((n) => n.endsWith(".html")); if (h) return pathToFileURL(join(cwd, h)).href; } catch {}
  return null;
}
/** The one command Claude Code wants run after the user's yes (its OUTWARD line), or null: then nothing is waiting for a yes. */
export const outwardLine = (text: string) => /^\s*OUTWARD:\s*`?(.+?)`?\s*$/im.exec(text)?.[1]?.trim() || null;
export type Outward = { args: string[]; remote: string; branch: string; where: string; local: boolean };
/** The one action Aide may do after a yes: `git push [-u] [remote] [branch]`, nothing chained, no shell. Anything else is
 *  null (then nothing waits for a yes). Remote and branch are made concrete here, so the yes is for exactly this push. */
export function parseOutward(line: string | null, cwd: string): Outward | null {
  if (!line || /[;&|`$<>(){}\\'"*?!#~\n]/.test(line)) return null;
  const w = line.trim().split(/\s+/);
  if (w[0] !== "git" || w[1] !== "push") return null;
  const rest = w.slice(2).filter((x) => x !== "-u" && x !== "--set-upstream");
  if (rest.some((x) => x.startsWith("-")) || rest.length > 2) return null;
  const remotes = String(git(cwd, ["remote"]).stdout ?? "").trim().split("\n").filter(Boolean);
  const remote = rest[0] ?? (remotes.includes("origin") ? "origin" : remotes[0]);
  if (!remote || !remotes.includes(remote)) return null;
  const branch = rest[1] ?? String(git(cwd, ["branch", "--show-current"]).stdout ?? "").trim();
  if (!branch || !/^[A-Za-z0-9._\/-]+$/.test(branch) || branch.includes("..") || branch.startsWith("/")) return null;
  const url = String(git(cwd, ["remote", "get-url", remote]).stdout ?? "").trim();
  const host = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(url)?.[1] ?? /^[^/@]+@([^/:]+):/.exec(url)?.[1];
  const where = url.startsWith("file://") || (!host && url) ? "another folder on this Mac" : host ?? "";
  if (!where) return null;
  return { args: ["push", remote, branch], remote, branch, where, local: where === "another folder on this Mac" };
}
/** What is read aloud from Claude Code's answer: without the PREVIEW and OUTWARD lines, paths or code. */
// Every word stays: inline code loses only its backticks, a path is said by its last name. A fenced code block is not read
// out (it is said as "some code"), nor a sentence that asks the user to change a setting to unblock a command.
export const spoken = (text: string) => text.replace(/^\s*(PREVIEW|OUTWARD):.*$/gim, "").replace(/```[\s\S]*?```/g, " (some code) ")
  .replace(/`([^`]*)`/g, "$1").replace(/\*\*|__/g, "")
  .replace(/(?:~|\/Users|\/private|\/var|\/tmp|\/Volumes)\/(?:[^/\n]*?\/)*([^\s/]+)/g, "$1")
  .split(/(?<=[.!?])\s+/).filter((x) => !/\b(sandbox|allowUnsandboxed|dangerouslyDisableSandbox|permission settings?)\b/i.test(x)).join(" ")
  .replace(/\s+/g, " ").trim().slice(0, 700);
/** Version-control words a non-programmer would not follow, said in plain English (what Aide reads aloud from a result). */
export const plainWords = (text: string) => text
  // a file is named by what it is, not by its file name ("index.html" is "the page")
  .replace(/\b(?:(?:the|a|an)\s+)?(?!(?:node|next|vue|three|d3)\.js\b)[\w-]+\.html?\b(?:\s+(?:file|page)\b)?/gi, "the page")
  .replace(/\b(?:(?:the|a|an)\s+)?(?!(?:node|next|vue|three|d3)\.js\b)[\w-]+\.(?:css|js|mjs|ts|tsx|jsx|json|md|py|txt|sh|yml|yaml|toml)\b(?:\s+file\b)?/gi, "a file")
  .replace(/\b(?:pre|post)[- ](?:commit|push) hooks?\b/gi, "safety check")
  .replace(/\buncommitted\b/gi, "unsaved").replace(/\bunpushed\b/gi, "unsent").replace(/\bcommitting\b/gi, "saving")
  .replace(/\bgit\s+push(?:\s+(?!to\b|so\b|and\b|but\b)[\w./-]+){0,2}/gi, "sending the saved changes")
  .replace(/\b(?:as |in )?(?:commit|version|hash)\s+[0-9a-f]{7,40}\b/gi, "")
  .replace(/\s*\(?\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b\)?/gi, "")
  .replace(/\b(?:the\s+)?(?:origin\/main|origin\s+main|origin|remote)\b(?:\s+repository)?/gi, "the shared copy")
  // the branch named main is never said: "saved it on main" is "saved it", "the main branch" is "the project"
  .replace(/\b(?:the\s+)?`?(?:main|master)`?\s+(?:branch|version)\s+of\s+(?=(?:the|this|your)\b)/gi, "")
  .replace(/\s+(?:on|to|into|from)\s+(?:the\s+)?(?:(?:branch|version)\s+(?:(?:called|named)\s+)?)?`?(?:main|master)\b`?(?:\s+(?:branch|version)\b)?(?=\s*(?:[.,;!?)]|$)|\s+(?:and|so|but|with)\b)/gi, "")
  .replace(/\b(?:the\s+)?(?:(?:branch|version)\s+(?:(?:called|named)\s+)?`?(?:main|master)\b`?|`?(?:main|master)`?\s+(?:branch|version)\b)/gi, "the project")
  .replace(/\bbranch(es)?\b/gi, (_, p) => (p ? "versions" : "version"))
  .replace(/\b(?:pre-run |permission |pre-tool |safety )?hooks?\b/gi, "safety check")
  .replace(/\bcommitted\b/gi, "saved").replace(/\ba commit\b/gi, "a saved version").replace(/\bcommits\b/gi, "saved versions").replace(/\bcommit\b/gi, "save")
  .replace(/\bpushed\b/gi, "sent").replace(/\bpushing\b/gi, "sending").replace(/\bpush\b/gi, "send")
  .replace(/\brepo(sitory)?\b/gi, "project").replace(/\bgit\b/gi, "version history")
  .replace(/\bthe the\b/gi, "the").replace(/\s+([.,;!?])/g, "$1").replace(/\s+/g, " ").trim()
  .replace(/(^|[.!?]\s+)([a-z])/g, (_, a, b) => a + b.toUpperCase());

/** One journal line per task: the welcome page shows it beside the card, and the fresh session reads it. */
export function writeJournal(x: Task, error?: string) {
  const f = journal();
  mkdirSync(join(f, ".."), { recursive: true });
  const did = x.ok ? plainWords(spoken(x.did)) || "It was done." : x.did;
  appendFileSync(f, JSON.stringify({
    at: x.at, kind: "first-run", source: "aide:first-run", title: `Asked: ${x.asked}`, did, project: x.project, cwd: x.cwd,
    path: x.path, finished: !!x.ok, ...(x.session ? { session_id: x.session } : {}), ...(x.preview ? { url: x.preview } : {}),
    ...(error ? { error: error.slice(0, 300) } : {}), text: `Asked: ${x.asked} · ${x.ok ? "Done" : "Not finished"} in ${x.project}: ${did}`,
  }) + "\n");
}

export type Deps = { say: (line: string) => void; card?: (line: string) => void; openPreview?: (url: string) => Promise<unknown>;
  /** what is in front of the user, asked only when the words name no project (src/user-projects.ts choose) */
  front?: () => Promise<UP.Front> };

/** The first task: routed, run, said, written down. */
export async function doTask(text: string, d: Deps, picked?: string): Promise<Task | null> {
  const t = talk();
  const path: Path = pathNow();
  // path B: the project and the worker, the same choice as for every later request (src/project-work.ts)
  const at = PW.halts();
  choosing = true;
  const r0 = path === "continue" ? await PW.prepare(text, { front: d.front, first: true, cwd: picked, wait: d.say }).finally(() => { choosing = false; }) : null;
  choosing = false;
  if (PW.halts() !== at) { d.say(LINES.stopped); return null; }
  if (r0?.kind === "none") { d.say(LINES.scratchHi); return null; }
  if (r0?.kind === "say") { d.say(r0.line); return null; }
  const who = r0?.kind === "go" ? r0.worker : null, changes = !who || who.access === "change";
  const p = r0?.kind === "go" ? PW.workerPlan(r0.entry, r0.worker, text) : plan(text, path);
  // a new project gets its version history from Aide, outside the sandbox (inside it, git may not create .git)
  if (path === "scratch") ensureRepo(p.cwd);
  d.say(r0?.kind !== "go" ? LINES.startA(describe(text)) : who!.name === UP.BUILDER.name ? LINES.startB(p.name) : `${r0.made ? `${PW.news(r0.entry, who!)} ` : ""}${PW.HERE(r0.entry, who!)} I'll tell you when it's done.`);
  if (who) d.card?.(`${who.name} · ${p.name}`);
  const before = path === "continue" && changes ? UP.theirs(p.cwd, unsaved(p.cwd)) : new Map<string, string>();
  const r = await run(p);
  const left = () => { if (who && changes) UP.noteLeft(p.cwd, before, unsaved(p.cwd)); };
  left();
  if (path === "scratch") saveVersion(p.cwd, `First version: ${text.trim().slice(0, 60)}`);
  const x: Task = { at: new Date().toISOString(), path, asked: text.trim(), project: p.name, cwd: p.cwd, session: r.session, ok: r.ok,
    did: r.ok ? r.text : r.stopped ? "Stopped by the user before the end." : "Not finished: Claude Code stopped before the end." };
  if (!r.ok) {
    writeJournal(x, r.error);
    save({ ...talk(), tasks: [...talk().tasks, x], pending: null });
    // never the raw error: it is in the journal line's error field, not in what Aide says
    d.say(r.stopped ? LINES.stopped : /ENOENT|not found|log ?in|auth/i.test(r.error ?? "") ? LINES.noClaude : LINES.failed(p.name));
    return x;
  }
  const said: string[] = [plainWords(spoken(r.text)) || "It's done."];
  if (path === "scratch") {
    const url = previewOf(r.text, p.cwd);
    let shown = false;
    if (url) { x.preview = url; try { if (d.openPreview) { await d.openPreview(url); shown = true; } } catch {} }
    said.push(shown ? LINES.previewA : LINES.noPreviewA);
  }
  const { out, line } = changes ? sendQuestion(r.text, p.cwd, path === "scratch" ? null : before, text) : { out: null, line: "" };
  left();
  x.asks = !!out;
  if (line) said.push(line);
  if (who && r.session) UP.keepSession(p.cwd, who.name, r.session); // later requests go on in this chat
  writeJournal(x);
  const now = talk();
  save({ ...now, tasks: [...now.tasks, x], sessions: { ...(now.sessions ?? {}), ...(r.session ? { [p.cwd]: r.session } : {}) },
    pending: out ? { cwd: p.cwd, args: out.args, where: out.where, at: new Date().toISOString(), asked: x.asked, project: p.name } : null });
  if (!t.tasks.some((y) => y.ok)) said.push(LINES.next); // the first task done: on to "let Aide see what you see"
  d.say(said.join(" "));
  return x;
}

/** The send a result asks for (its OUTWARD line), made ready for a yes: the one push, and what is said. before: the files that
 *  were not saved before the task (null: a new project, Aide saved it all already). out null: nothing waits for a yes. */
export function sendQuestion(result: string, cwd: string, before: Map<string, string> | null, asked: string): { out: Outward | null; line: string } {
  const want = outwardLine(result), out = parseOutward(want, cwd);
  if (!out) return { out: null, line: want ? LINES.cannotOut : "" };
  // save first: what a yes would send must be what was just made
  const saved = before ? saveTaskChanges(cwd, before, `${asked.trim().slice(0, 60)} (saved by Aide before sending)`) : !unsaved(cwd).size;
  const here = String(git(cwd, ["branch", "--show-current"]).stdout ?? "").trim();
  if (!saved || out.branch !== here) return { out: null, line: LINES.notSaved };
  // before asking: what will be sent, and where; then the yes is for that one push only
  return { out, line: LINES.askOut(out.where, out.local) };
}

/** Who saves a version when the Mac has no git name set (a new user): Aide, for this project only. */
const ident = (cwd: string) => (String(git(cwd, ["config", "user.email"]).stdout ?? "").trim() ? [] : ["-c", "user.name=Aide", "-c", "user.email=aide@this-mac.local"]);
/** A new project folder becomes a git repository (Aide does it, not Claude Code in its sandbox). */
export function ensureRepo(cwd: string): boolean {
  if (existsSync(join(cwd, ".git"))) return true;
  if (!hasGit()) return false;
  return spawnSync("git", ["-C", cwd, "init", "-q", "-b", "main"], { timeout: 10_000 }).status === 0;
}
/** Saves whatever changed in the project as one version (nothing to save: nothing happens). true when a version was made. */
export function saveVersion(cwd: string, message: string): boolean {
  if (!hasGit() || !existsSync(join(cwd, ".git"))) return false;
  if (spawnSync("git", ["-C", cwd, "add", "-A"], { timeout: 30_000 }).status !== 0) return false;
  if (!String(git(cwd, ["status", "--porcelain"]).stdout ?? "").trim()) return false;
  return spawnSync("git", ["-C", cwd, ...ident(cwd), "commit", "-q", "--no-verify", "-m", message], { timeout: 30_000 }).status === 0;
}

/** Another question is open: a "yes" could be meant for it, so the waiting send question is closed (nothing is sent). */
export function dropSend() {
  try { const t = talk(); if (t.pending) save({ ...t, pending: null }); } catch {}
}

// Files that are never saved for sending (the same names scripts/commit-mine.mjs refuses)
const SECRET = /^(\.env(\..*)?|credentials.*\.json|settings\.local\.json|id_(rsa|ed25519)|.*\.(pem|p12|key|keychain))$/i;
/** The project's unsaved files, each with a fingerprint of what is in it now. */
export function unsaved(cwd: string): Map<string, string> {
  const out = new Map<string, string>();
  const r = git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"]);
  const top = String(git(cwd, ["rev-parse", "--show-toplevel"]).stdout ?? "").trim();
  for (const e of String(r.stdout ?? "").split("\0").filter(Boolean)) {
    const file = e.slice(3);
    let mark = "gone";
    try { mark = createHash("sha1").update(readFileSync(join(top, file))).digest("hex"); } catch {}
    out.set(file, `${e.slice(0, 2)} ${mark}`);
  }
  return out;
}
/** Saves what the task changed, so a yes sends this version and not an older one. false when it cannot be done cleanly:
 *  the task touched work the user had not saved, a secret file appeared, or the save did not go through. */
export function saveTaskChanges(cwd: string, before: Map<string, string>, message: string): boolean {
  if (!hasGit()) return false;
  const now = unsaved(cwd);
  const mine = [...now].filter(([f, mark]) => before.get(f) !== mark).map(([f]) => f);
  if (mine.some((f) => before.has(f) || SECRET.test(basename(f)))) return false;
  if ([...before.keys()].some((f) => !now.has(f))) return false;
  if (!mine.length) return true;
  const top = String(git(cwd, ["rev-parse", "--show-toplevel"]).stdout ?? "").trim();
  const paths = mine.map((f) => `:(top,literal)${f}`);
  if (spawnSync("git", ["-C", top, "add", "--", ...paths], { timeout: 30_000 }).status !== 0) return false;
  // the repository's own hooks do not run here: this is outside the sandbox and before any yes
  return spawnSync("git", ["-C", top, ...ident(cwd), "-c", "core.hooksPath=/dev/null", "commit", "-q", "--no-verify", "-m", message, "--only", "--", ...paths], { timeout: 30_000 }).status === 0;
}

/** The user's plain yes to the outward question: Aide does that one push itself, once, as git with fixed arguments. */
export async function runYes(d: Deps): Promise<boolean> {
  const t = talk();
  const q = t.pending;
  save({ ...t, pending: null });
  if (!q || !Array.isArray(q.args) || q.args[0] !== "push" || q.args.length !== 3) return false;
  if (isOff(q.cwd)) { d.say(UP.offLine(q.project)); return false; } // switched off since the question
  d.say(LINES.yesStart);
  const r = await new Promise<{ code: number | null }>((done) => {
    try {
      const c = spawn("git", ["-C", q.cwd, ...q.args], { cwd: q.cwd, stdio: "ignore", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
      current = { child: c, stopped: false };
      const timer = setTimeout(() => c.kill("SIGTERM"), 5 * 60_000);
      c.on("close", (code) => { clearTimeout(timer); current = null; done({ code }); });
      c.on("error", () => { clearTimeout(timer); current = null; done({ code: -1 }); });
    } catch { done({ code: -1 }); }
  });
  const ok = r.code === 0;
  writeJournal({ at: new Date().toISOString(), path: t.tasks.slice(-1)[0]?.path ?? pathNow(), asked: `Yes to: ${q.asked}`, project: q.project, cwd: q.cwd, ok,
    did: ok ? `After the user's yes, Aide sent the saved changes to ${q.where}, and it went through.` : `Not finished: after the user's yes, sending the saved changes to ${q.where} did not go through.` },
    ok ? undefined : `exit ${r.code}`);
  d.say(ok ? LINES.yesDone(q.where) : LINES.yesFailed);
  return ok;
}
export function sayNo(d: Deps) {
  save({ ...talk(), pending: null });
  d.say(LINES.noDone);
}
const describe = (text: string) => {
  const w = text.trim().replace(/[.?!]+$/, "").replace(/^(can you |could you |please |i want you to |i'd like you to )/i, "")
    .replace(/^(build|make|create|write|start)\s+(me\s+|us\s+)?/i, "");
  return w.length > 3 && w.length < 80 ? w : "that";
};

/** The journal lines of this first run, oldest first: what the fresh session is given (and nothing else). */
export function firstRunLines(): any[] {
  const out: any[] = [];
  try { for (const l of readFileSync(journal(), "utf8").split("\n")) { try { const r = JSON.parse(l); if (r?.source === "aide:first-run") out.push(r); } catch {} } } catch {}
  return out;
}
const RECALL_SYSTEM = [
  "You are Aide, a voice partner for Claude Code, in a brand-new session. You remember nothing except the journal lines below, which Aide wrote on this Mac.",
  "Answer the user's question from those lines only: say what they asked for, which project it went to, and what the result was. If a line says it was not finished, say so.",
  "Two or three short spoken sentences in plain English. No file paths, commands, dates in numbers or ids. Do not invent anything that is not in the lines.",
].join("\n");

/** The memory proof: a new Claude Code process (no earlier chat, no tools) answers from the journal alone. */
export async function recall(question: string, d: Deps): Promise<string> {
  d.card?.(LINES.freshCard);
  const lines = firstRunLines();
  const facts = lines.map((r, i) => `${i + 1}. Asked: ${String(r.title ?? "").replace(/^Asked:\s*/, "")} | Project: ${r.project} | Finished: ${r.finished === false ? "no" : "yes"} | Result: ${r.did}`).join("\n");
  const cwd = join(AIDE_HOME(), "work", "first-run");
  mkdirSync(cwd, { recursive: true });
  const r = await run({ path: "scratch", cwd, name: "", fresh: true, prompt: `${question}\n\n[Aide's journal]\n${facts}`,
    args: ["-p", "--output-format", "json", "--model", process.env.VS_FIRST_RUN_RECALL_MODEL ?? "haiku", "--system-prompt", RECALL_SYSTEM,
      "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"] }, 90_000);
  // Claude Code could not answer: the same lines, put together by code (still only the journal, never an error text)
  const first = lines.find((l) => !String(l.title ?? "").startsWith("Asked: Yes to:")) ?? lines[0];
  const fallback = !first ? "" : first.finished === false
    ? `You asked me: ${String(first.title).replace(/^Asked:\s*/, "")}. I started it in your ${first.project} project, but it didn't finish.`
    : `You asked me: ${String(first.title).replace(/^Asked:\s*/, "")}. I did it in your ${first.project} project. ${first.did}`;
  const answer = plainWords(r.ok && r.text ? spoken(r.text) : spoken(fallback));
  save({ ...talk(), proved: new Date().toISOString() });
  d.say(`${answer} ${LINES.end}`.trim());
  return answer;
}

/** Called by the coworker for every sentence the user says: null when the normal Aide takes it, else the first run's work
 *  (the coworker does not wait for it, so the user can talk, or say stop, while a task runs). */
export function heard(text: string, d: Deps): Promise<unknown> | null {
  // the answer to "Which project?" (src/project-work.ts): the request given before it goes there
  const a = PW.answered(text);
  if (a && "no" in a) return Promise.resolve(d.say("Okay, I won't start it."));
  if (a) return a.choice.first ? doTask(a.choice.text, d, a.cwd) : PW.goOn(a.choice, a.cwd);
  const r = route(text);
  if (!r) return null;
  if (r.kind === "advance") { advance("apply", "fill"); return Promise.resolve(); }
  if (r.kind === "recall") return recall(text, d);
  if (r.kind === "yes") return runYes(d);
  if (r.kind === "no") return Promise.resolve(sayNo(d));
  return doTask(text, d);
}
