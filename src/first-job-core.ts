// What the three starts of the last page share (src/first-job.ts): the one state file the page reads, a small private file for
// what a restart must not lose, and one way to run Claude Code (the same runner as the first run, src/first-run-talk.ts).
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as P from "./aide-paths.js";
import * as FR from "./first-run-talk.js";
import { typing } from "./first-run-card.js";
import * as taskLog from "./tasks.js";
import type { Program } from "./first-job-programs.js";

export type Kind = "apply" | "fix" | "build";
export type Field = { id: string; label: string; long: boolean; answer: string; source: string; quote: string; state: "empty" | "working" | "filled" | "ask" | "said" | "kept";
  /** apply: found, but its source does not prove it: the user is asked to check it */ check?: boolean;
  /** apply, a box of a live form (first-job-form.ts) */ kind?: string; required?: boolean; max?: number; options?: string[] };
/** fix: an agent of the project, and the proof it is suggested on. kit: one of the basic three */
export type Agent = { name: string; does: string; may: string; access?: "read" | "change"; words?: string[]; why?: string; kit?: boolean };
/** fix: what to ask for next, from what Aide read, and why */
export type Idea = { ask: string; why: string; say: string };
/** apply: one thing most programs ask of a founder, and where it is (first-job-things.ts). ask: only the user can show it;
 *  can: what they can press for it */
export type Thing = { id: string; name: string; of: "you" | "company"; state: "wait" | "on" | "found" | "ask" | "kept" | "off"; value: string; where: string; note: string; path?: string; url?: string; can?: string[] };
export type Job = {
  id: string; kind: Kind; phase: string; say: string; error: string; at: string; played: boolean;
  /** started on Program Apply's own page (Command Center), also when the first run is over */
  page?: boolean;
  /** id: the project's entry in Aide, once it has one */
  project?: { cwd: string; name: string; id?: string };
  projects?: { cwd: string; name: string; detail: string }[];
  /** apply: the shortlist while one is picked, the day it was checked, and the picked one (null: just practice), kept to the end */
  programs?: Program[]; checked?: string; program?: Program | null;
  products?: { name: string; detail: string }[];
  form?: Field[];
  /** help: the short line under a question of the application material. check: it asks whether a found answer is right */
  ask?: { id: string; question: string; help?: string; check?: boolean } | null;
  /** apply: none of the projects was it. The form is filled only from what the user says here */
  told?: boolean;
  check?: string;
  /** apply: the program's form in Aide's own browser. at: the box Aide is in, done: the boxes it has been in, sent: the user pressed Submit */
  web?: { run: number; at: string; done: string[]; sent?: boolean; url?: string };
  /** apply from the three starts: project first, program last. sources: what is read for it, and how far that is */
  things?: Thing[]; /** false: the user said they show things themselves, so nothing was looked for */ looked?: boolean; /** the user's own profile page is open in their browser, and Aide reads it */ peek?: boolean;
  flow?: boolean; sources?: { id: "files" | "chats" | "github" | "you"; name: string; state: "wait" | "ask" | "on" | "done" | "off"; note: string }[];
  /** fix: what was asked for now, and what was done for it so far, by the four things Aide adds to a session */
  /** fix: the agents the user said yes to here, the ones Aide suggests, the one at work */
  team?: Agent[]; suggest?: Agent[]; ideas?: Idea[]; who?: string; skills?: string[]; offer?: { kind: "skill"; yes: string } | null;
  asked?: string; did?: { kind: "see" | "remember" | "change" | "act"; note: string }[];
  change?: { summary: string; url: string; text: string; before: string; after: string };
  parts?: { tab: string; memory: string; skill: string };
  tab?: { service: string; view: string; title: string };
  /** fix: the user's own last request in the project, from its chats (first-job-last.ts), while the first step is asked for */
  last?: { text: string; day: string };
  /** fix, and build "own": the changes made so far, oldest first. The latest kept one can be undone. */
  steps?: Step[];
  /** fix: the board card of the step that is made or was made last (each step has its own) */
  card?: string;
  /** build: where the new thing lives, the question about it with its two answers, and what is there of one of its own */
  where?: "inside" | "own";
  choices?: { id: string; label: string }[];
  own?: { folder: string; page: string; saved: boolean };
  /** build: the card the skill added last */
  added?: string;
  /** the user's own words that Aide can start nothing with here, shown beside its answer */
  heard?: string;
};
export type Step = { n: number; asked: string; summary: string; state: "kept" | "undone" };
/** quiet: what Aide was still saying, or had waiting to say, is over: drop it */
export type JobDeps = FR.Deps & { point?: (o: { url: string; text?: string }) => Promise<boolean>; move: (view: string) => void;
  /** Aide's voice is sounding, or lines wait for it. Without it a line counts as begun when it is given to the voice. */ speaking?: () => boolean };
/** What is kept beside the page's file: the engine's own notes (the page never reads it). */
export type Work = { /** the line on how a project's tab differs from Claude Code was said */ tabSaid?: boolean; id?: string; words?: string; product?: string; queue?: string[]; saved?: number; pid?: number; touched?: string[]; bash?: boolean; spans?: [number, number][]; asked?: string;
  /** the change that is being made: its number (its copy and its card are named by it), and that the user said stop */
  n?: number; card?: string; stopping?: boolean; /** apply: what the user did not open */ shut?: string[]; /** fix: past chats stay unread */ nochats?: boolean; /** apply: the form's tab in Aide's browser */ tab?: string; where?: "inside" | "own" };
/** The file with no job in it: only that a press was heard, and what Aide said to it. */
type Note = { at: string; say: string; heard?: string };

export const jobFile = () => join(P.meDir(), "first-job.json");
export const actFile = () => join(P.meDir(), "first-job-act.jsonl");
const workFile = () => join(P.meDir(), "first-job-work.json");
export const jobDir = () => { const d = join(P.AIDE_HOME(), "work", "first-job"); mkdirSync(d, { recursive: true }); return d; };

const read = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
export function write(f: string, v: unknown) {
  mkdirSync(P.meDir(), { recursive: true });
  writeFileSync(f + ".tmp", JSON.stringify(v, null, 2) + "\n");
  renameSync(f + ".tmp", f);
}

export const jobNow = (): Job | null => { const j = read<Job | null>(jobFile(), null); return j && typeof j.id === "string" && j.kind && j.phase ? j : null; };
export const work = (): Work => read<Work>(workFile(), {});
export const keepWork = (p: Partial<Work>) => write(workFile(), { ...work(), ...p });

export const TERMINAL = new Set(["done", "undone", "failed"]);

let n = 0;
export function begin(kind: Kind, phase: string, more: Partial<Job> = {}): Job {
  const j: Job = { id: `job-${Date.now()}-${++n}`, kind, phase, say: "", error: "", at: new Date().toISOString(), played: false, ...more };
  write(jobFile(), j);
  write(workFile(), { id: j.id });
  return j;
}
/** Changes the job `id`, and only that one: work that ends after another start has begun writes nothing. */
export function patch(id: string, p: Partial<Job>): Job | null {
  const j = jobNow();
  if (!j || j.id !== id) return null;
  const next = { ...j, ...p, at: new Date().toISOString() } as Job;
  write(jobFile(), next);
  return next;
}
/** A press or words that changed nothing must still be seen: the page waits until this file is another one. */
export function heardIt(line?: string, heard?: string) {
  if (line) line = typing(line);
  const j = jobNow();
  if (j) patch(j.id, line ? { say: line, heard } : {});
  else write(jobFile(), { at: new Date().toISOString(), say: line ?? "", ...(heard ? { heard } : {}) } satisfies Note);
}
/** The file as it is, to see whether something changed it */
export const mark = () => { try { return readFileSync(jobFile(), "utf8"); } catch { return ""; } };
export const isNow = (id: string) => jobNow()?.id === id;
export function clearJob() { rmSync(jobFile(), { force: true }); rmSync(workFile(), { force: true }); }
export const act = (a: Record<string, unknown>) => { mkdirSync(P.meDir(), { recursive: true }); appendFileSync(actFile(), JSON.stringify({ at: new Date().toISOString(), ...a }) + "\n"); };

/** The phases that say "I'm at it": their line is over the moment the work ends */
export const RUNNING = new Set(["reading", "working", "making"]);
// One order everywhere: Aide begins a line, then the page and the board show what it says. So what comes after a line that is
// still being said waits for its end (longest TURN_MS), or for the user's own words or press, which cut it.
const TURN_MS = 25_000;
const waiting = new Set<() => void>();
let cutting = false;
/** Until Aide's voice is free. At once when it is, or when the user cuts in. */
export async function turn(d: JobDeps): Promise<void> {
  if (cutting || !d.speaking?.()) return;
  await new Promise<void>((done) => {
    const end = Date.now() + TURN_MS;
    const go = () => { clearInterval(t); waiting.delete(go); done(); };
    const t = setInterval(() => { if (!d.speaking!() || Date.now() > end) go(); }, 40);
    waiting.add(go);
  });
}
/** The user cut in: what waited for the voice is done now, without a word. true: there was something, so the job's last line was
 *  never heard. */
export async function settle(): Promise<boolean> {
  if (!waiting.size) return false;
  cutting = true;
  try { for (let quiet = 0; quiet < 3; quiet++) { if (waiting.size) quiet = 0; for (const go of [...waiting]) go(); await new Promise((r) => setTimeout(r, 0)); } } finally { cutting = false; }
  return true;
}
export const held = () => waiting.size > 0;
/** Aide says a line, and the job's card shows it: as soon as the line before it is over. Nothing is said for a job that is over,
 *  replaced, or gone on to something else meanwhile. */
export async function say(d: JobDeps, id: string, line: string, p: Partial<Job> = {}): Promise<boolean> {
  const was = jobNow();
  line = typing(line); // no microphone: it asks to type, on the page too
  if (was?.id !== id) return false;
  if (!cutting && d.speaking?.()) {
    await turn(d);
    if (jobNow()?.id !== id || jobNow()!.phase !== was.phase) return false;
  }
  if (!cutting) d.say(line);
  return !!patch(id, { heard: undefined, ...p, say: line });
}
export async function fail(d: JobDeps, id: string, line: string, p: Partial<Job> = {}) {
  if (!(await say(d, id, line, { ...p, phase: "failed", error: line, ask: null })) || !isNow(id)) return; // gone meanwhile (Finish): no page is moved
  cardEnd(d, id, { ok: false, text: line });
  d.move("end");
}
/** A line that answers words Aide could not use here. It is on the page too, not only said. */
export function hint(d: JobDeps, line: string) { const j = jobNow(); if (j) void say(d, j.id, line); else { heardIt(line); d.say(line); } }

// ---------------------------------------------------------------- the job on the work board

type Card = Omit<FR.Job, "id" | "known">;
const cards = new Map<string, FR.Job>();
/** The job gets a card, and by it a line on the work board: under its own project, as any job of a role. */
export function cardStart(d: JobDeps, id: string, c: Card) { const j = { ...c, id, known: true }; cards.set(id, j); try { d.job?.start(j); } catch {} }
export const cardChat = (d: JobDeps, id: string, session: string) => { const j = cards.get(id); if (j) try { d.job?.chat?.(j, session); } catch {} };
export const cardTool = (d: JobDeps, id: string, name: string, input: any) => { const j = cards.get(id); if (j) try { d.job?.tool(j, name, input); } catch {} };
/** The work of the job is over. look: it waits on the board until the user has checked it off. */
export function cardEnd(d: JobDeps, id: string, o: { ok: boolean; stopped?: boolean; session?: string; text?: string; look?: boolean }) {
  const j = cards.get(id);
  if (!j) return;
  cards.delete(id);
  try { d.job?.end(j, o); } catch {}
}
/** (look is written also when it is off: the board lays each line over the one before.) What the user did with it since (kept, undone, checked, stopped), or what a restart left: written over its last line. */
export function cardNote(id: string, p: { status?: "done" | "failed"; summary: string; look?: boolean; undone?: boolean }, d?: JobDeps | null) {
  try { (d?.job as { note?: (id: string, text: string) => void } | undefined)?.note?.(id, p.summary); } catch {}
  try {
    const t = taskLog.latest().find((x) => x.id === id);
    if (t) taskLog.record({ ...t, status: "done", look: false, ...p });
  } catch {}
}
/** There is a page to look at: the card gets an Open button (Command Center presses {"do": "open"}) */
export function cardPage(id: string) { try { const t = taskLog.latest().find((x) => x.id === id); if (t) taskLog.record({ ...t, page: true }); } catch {} }
/** The job is left half way: a card at work is ended, one that waits for the user is written down as stopped. */
export function cardStop(d: JobDeps | null, id: string) {
  if (cards.has(id) && d) return cardEnd(d, id, { ok: false, stopped: true });
  cardNote(id, { status: "failed", summary: "Stopped by the user." });
}

// ---------------------------------------------------------------- Claude Code

export const STAND_IN = "AIDE-STAND-IN";
type Live = { id: string; kill: () => void; stopped: boolean };
const live = new Set<Live>();
/** Ends every Claude Code process of the starts. true when there was one. */
export function halt(): boolean {
  let did = false;
  for (const x of live) { if (!x.stopped) did = true; x.stopped = true; x.kill(); }
  return did;
}

export type Answer = { ok: boolean; text: string; played: boolean; session?: string; why?: "stopped" | "timeout" | "noclaude" | "failed"; error?: string };
/** Runs one plan. The time limit and a stop are told apart from Claude Code's own failures. */
export async function runClaude(id: string, plan: FR.Plan, timeoutMs: number, on: { pid?: (n: number) => void; line?: (l: string) => void } = {}): Promise<Answer> {
  const me: Live = { id, stopped: false, kill: () => {} };
  let late = false, timer: NodeJS.Timeout | undefined, hard: NodeJS.Timeout | undefined;
  live.add(me);
  const r = await FR.run(plan, timeoutMs + 5000, false, {
    line: on.line,
    child: (c) => {
      // SIGTERM first; a child that ignores it is ended for good, so nothing keeps writing after "stopped"
      me.kill = () => { try { c.kill("SIGTERM"); } catch {} hard = setTimeout(() => { try { c.kill("SIGKILL"); } catch {} }, 3000); };
      if (c.pid) on.pid?.(c.pid);
      timer = setTimeout(() => { late = true; me.kill(); }, timeoutMs);
      if (me.stopped) me.kill();
    },
  });
  clearTimeout(timer); clearTimeout(hard);
  live.delete(me);
  const played = r.text.includes(STAND_IN) || String(r.error ?? "").includes(STAND_IN);
  const text = r.text.split(STAND_IN).join("").trim();
  if (me.stopped) return { ok: false, text: "", played, why: "stopped" };
  if (late) return { ok: false, text: "", played, why: "timeout" };
  if (r.ok) return { ok: true, text, played, session: r.session };
  const error = r.error ?? "";
  return { ok: false, text: "", played, session: r.session, error, why: /ENOENT|not found|log ?in|logged|auth|api key|credential/i.test(error) ? "noclaude" : "failed" };
}
export const WHY = {
  stopped: "Okay, I stopped it.",
  timeout: "Claude Code took too long, so I stopped it. You can try again.",
  noclaude: "I can't start Claude Code on this Mac. Open Terminal once, type claude, and log in. Then try again.",
  failed: "Claude Code couldn't finish that. You can try again.",
  unreadable: "I got an answer I couldn't read. You can try again.",
};

export const MODEL = () => process.env.VS_FIRST_JOB_MODEL ?? "sonnet";
/** A question to Claude Code with no tools at all: everything it may know is in the words given to it. */
export function ask(id: string, system: string, prompt: string, timeoutMs = Number(process.env.VS_FIRST_JOB_TIMEOUT_MS ?? 4 * 60_000), model = MODEL()) {
  const args = ["-p", "--output-format", "json", "--model", model, "--system-prompt", system, "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"];
  return runClaude(id, { path: "continue", cwd: jobDir(), name: "", fresh: true, prompt, args }, timeoutMs);
}
/** The first {...} in an answer, or null. */
export function jsonIn(text: string): any {
  try { return JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? ""); } catch { return null; }
}
/** Words that ask for something to be done now, not an answer: "play morning coffee", "can you open my mail" */
export const wish = (t: string) => /^\W*(?:(?:hey )?aide[,\s]+)?(?:(?:can|could|will|would) you |please (?!skip)|i want you to )\w/i.test(t)
  || /^\W*(?:play|pause|resume|mute|unmute|turn (?:up|down|on|off)|open|close|show me|apply(?! (?:to|for)\b))\b/i.test(t) && t.trim().split(/\s+/).length <= 6;
/** A name in the middle of a sentence's end: "Founders, Inc." gets no second full stop */
export const period = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
export const oneLine = (s: unknown, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const AGREE = "yes yeah yep yup sure ok okay please go ahead do it that this them all of the agents create make add allow sign in connect to github thanks thank you sounds good right correct fine let's lets us now".split(" ");
const AGREES = /\b(yes|yeah|yep|yup|sure|ok|okay|create|make|add|allow|sign|connect|go ahead|do it|sounds good)\b/;
const REFUSE = "no nope not now thanks don't dont skip it that them this none later thank you without go on create for me i please".split(" ");
const REFUSES = /\b(no|nope|skip|not now|later|don'?t|none|without)\b/;
/** What the user's words are to a yes-or-no question. Only a clear yes is a yes: a question, a "maybe" or anything with other
 *  words in it is not. "ask": they asked something back. "unclear": neither. */
export function answerOf(text: string): "yes" | "no" | "ask" | "unclear" {
  const t = text.toLowerCase().replace(/\u2019/g, "'").trim(), words = t.match(/[a-z']+/g) ?? [];
  if (/\?\s*$/.test(t) || /^\W*(?:(?:hm+|um+|well|but|and|so|wait|ok(?:ay)?)\W+)*(?:what|why|how|who|which|when|where|do|does|is|are|can|could|will|would|should|am)\b/.test(t) && !/^\W*(?:ok(?:ay)?\W+)?do (?:it|that)\b/.test(t)) return "ask";
  if (/\b(maybe|perhaps|not sure|depends|i guess|don'?t know|dunno)\b/.test(t) || !words.length) return "unclear";
  if (REFUSES.test(t) && words.every((w) => REFUSE.includes(w))) return "no";
  if (AGREES.test(t) && words.every((w) => AGREE.includes(w))) return "yes";
  return "unclear";
}
