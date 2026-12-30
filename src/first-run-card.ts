// First run (first-version spec 3, 5, 8.5): the state of the nine steps, and what Aide's card shows at each place in them.
// The welcome page (command-center cc/welcome.html, cc/firstrun.py) and Aide share one file, <Aide home>/me/first-run.json:
//   {step, view, name, say, say_for, mark, answer, missed, ...}
// step: voice, name, see, project, apply, change, build, yours, start, done. view: the place inside a step ("" is its first line).
// What the page tells Aide about its screen (shown, asks, fill) is a file of its own, me/first-run-page.json.
// Both sides read the file again before they write it, and nobody moves backwards. The words are in
// command-center/cc/firstrun-steps.json, and nowhere else. What Aide says and does is src/first-run-talk.ts.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AIDE_HOME, journal, meDir, projectsDir } from "./aide-paths.js";
import { folders, type Folder } from "./user-projects.js";

export type StartView = "" | "pick" | "job" | "end" | "done";

export const stateFile = () => join(meDir(), "first-run.json");

function fresh(): boolean {
  try { if (statSync(journal()).size > 0) return false; } catch {}
  // the built-in Program Apply example and the demo project are Aide's own, not the user's work
  try { return !readdirSync(projectsDir()).some((d) => !["fundraising", "demo-command-center"].includes(d) && existsSync(join(projectsDir(), d, "project.json"))); } catch { return true; }
}

export type Step = { step: string; path?: string; view?: string; name?: string; /** a line of Aide's own for one place (say_for), instead of the table's */ say?: string; say_for?: string;
  /** the Designer's question: what the user chose, and their own words */ mark?: Mark; answer?: string;
  /** how often the words did not fit at this place: the page may offer "Skip for now" */ missed?: number;
  started_at?: string; opened_at?: string; restart_asked_at?: string; back_at?: string;
  /** the guide bar (cc/firstrun.py nav): Pause and Finish later, how often Back or Next was pressed, the furthest stop reached and the stops left out */
  paused_at?: string; left_at?: string; visit?: number; far?: number; skipped?: string[];
  /** the last page (first-pick.ts): a pick that is being copied or did not work, and the project that was picked */
  pick?: { state: "busy" | "failed"; key: string; line: string }; picked?: string };
export type How = "auto" | "user" | "skip";
type Stop = { id: string; part: number; at: string; has: string[] };
const STOPS_FILE = fileURLToPath(new URL("../command-center/cc/firstrun-stops.json", import.meta.url));
export const stops = (): Stop[] => { try { return JSON.parse(readFileSync(STOPS_FILE, "utf8")).stops ?? []; } catch { return []; } };
/** The index of the stop a place belongs to (cc/firstrun.py stop_of, the same). */
export const stopOf = (key: string): number => {
  const all = stops();
  for (const want of [key, key.split("/")[0]]) { const i = all.findIndex((x) => x.has.includes(want)); if (i >= 0) return i; }
  return 0;
};
/** Paused, or left for later: nothing moves by itself and Aide says nothing of the walk. */
export const halted = (s = step()): boolean => !!(s?.paused_at || s?.left_at);
/** Pause, Finish later and Resume said in words (the bar's own presses are cc/firstrun.py nav). Resume bumps "visit": the
 *  place's line is said again. */
export function halt(what: "pause" | "resume" | "leave"): boolean {
  return locked(() => {
    const s = step();
    if (!s || (what === "resume" ? !halted(s) : what === "pause" ? halted(s) : !!s.left_at)) return false;
    const at = new Date().toISOString();
    writeState(what === "resume" ? { paused_at: undefined, left_at: undefined, visit: (s.visit ?? 0) + 1 } : what === "pause" ? { paused_at: at } : { left_at: at });
    return true;
  });
}
/** The furthest stop and what was left out, on the way from s to the place `to`. null: an automatic step waits, because the
 *  user went back to an earlier stop (cc/firstrun.py enter(), the same). */
function enter(s: Step, to: string, how: How): Pick<Step, "far" | "skipped"> | null {
  const all = stops(), i = stopOf(keyOf(s)), j = stopOf(to), far = Math.max(s.far ?? 0, i);
  let out = s.skipped ?? [];
  if (how === "auto" && i < j && i < far) return null;
  const p = permissions(), ax = p.accessibility !== false, sc = p.screen !== false;
  for (let k = i; k < j; k++) {
    const id = all[k].id, off = (id === "screen" && !(ax && sc)) || (id === "eyes" && !sc), skip = how === "skip" || k > i;
    if (!skip && !off) out = out.filter((x) => x !== id);
    else if (k >= far && !out.includes(id)) out = [...out, id];
  }
  return { far: Math.max(far, j), skipped: out };
}
export type Mark = "underline" | "color" | "any" | "other";

/** Ids of earlier first runs, still found in a home's file: the step that took their place. */
const OLD: Record<string, string> = { welcome: "voice", projects: "voice", ask: "see", key: "see", guide: "project",
  ...Object.fromEntries(["fundraising", "answers", "fill", "coach", "dash", "roles", "review", "tour"].map((s) => [s, "project"])) };
export const stepId = (id: string) => OLD[id] ?? id;
/** Places an older file may still name, and places with no line of their own: where they land (cc/firstrun.py PLACES, the same). */
const PLACES: Record<string, string> = { "yours/folders": "start/pick", "yours/go": "start/pick",
  "yours/": "yours/ready", "yours/why2": "yours/ready", "yours/t0": "yours/ready", "start/": "start/pick" };
const placed = (key: string) => PLACES[key] ?? key;
function read(s: any): Step {
  if (OLD[s.step]) s = { ...s, step: OLD[s.step], view: undefined, say: undefined };
  const at = `${s.step}/${s.view ?? ""}`, to = placed(at);
  if (to === at) return s;
  const [step, view] = to.split("/");
  return { ...s, step, view: view || undefined, say: undefined };
}

/** Where the first run is, or null when it is over (or never was: a home Aide already worked in). */
export function step(): Step | null {
  try {
    const s = JSON.parse(readFileSync(stateFile(), "utf8"));
    if (!s?.step || s.step === "done") return null;
    return read(s);
  } catch { return fresh() ? { step: "voice" } : null; }
}
/** "step/view": the name of a place in the first run */
export const keyOf = (s: { step: string; view?: string }) => `${s.step}/${s.view ?? ""}`;

export type StepWords = { id: string; name: string; say: string; example?: boolean; hear?: string; views?: Record<string, string>;
  /** in a line that names several things: the words at which each one is lit */ cues?: Record<string, Record<string, string>>;
  /** the line when no name was saved */ noname?: Record<string, string>; /** the line when a switch is not on */ off?: Record<string, string> };
const STEPS_FILE = fileURLToPath(new URL("../command-center/cc/firstrun-steps.json", import.meta.url));
export const stepWords = (): StepWords[] => { try { return JSON.parse(readFileSync(STEPS_FILE, "utf8")).steps ?? []; } catch { return []; } };

/** The table's line for a place, or null. */
export function lineOf(id: string, view = "", name = step()?.name ?? ""): string | null {
  const w = stepWords().find((x) => x.id === stepId(id));
  if (!w) return null;
  // an empty line of the table (start/job) is a place where Aide says nothing of its own
  const l = (view && switchOff() ? w.off?.[view] : undefined) ?? (!name && view ? w.noname?.[view] : undefined) ?? (view ? w.views?.[view] : undefined) ?? w.say;
  return l.replace(/ ?\[your name\]/g, name ? ` ${name}` : "").replace("[asks]", () => asksLine(page().asks));
}

/** The Mac said no, or not yet, to Accessibility or Screen Recording (false in permissions.json; no file says nothing) */
export const switchOff = (): boolean => { const p = permissions(); return p.accessibility === false || p.screen === false; };
/** Screen Recording is not on: Aide has no picture of the screen */
export const noScreen = (): boolean => permissions().screen === false;

/** What the page tells about its own screen (cc/firstrun.py page_note): the place that is drawn and stands still, what the
 *  example form asks for (counted from the form), and how far it is filled. */
export type Page = { /** where the example form's own window goes (src/first-run-window.ts); only the installed page says it */ place?: { x: number; y: number; w: number; h: number }; shown?: string; asks?: Asks; fill?: { n: number; total: number; label?: string } };
export type Asks = { total: number; text: number; dropdown: number; yesno: number; file: number };
export const pageFile = () => join(meDir(), "first-run-page.json");
export function page(): Page { try { return JSON.parse(readFileSync(pageFile(), "utf8")) ?? {}; } catch { return {}; } }
/** "12 things: 8 text boxes, a dropdown, a yes or no, and 2 file uploads.", from the form's own count */
export function asksLine(a?: Asks): string {
  const n = (k: keyof Asks) => Math.max(0, Math.floor(Number(a?.[k]) || 0));
  const some = (k: keyof Asks, one: string, many: string) => (n(k) === 1 ? one : n(k) ? `${n(k)} ${many}` : "");
  const parts = [some("text", "a text box", "text boxes"), some("dropdown", "a dropdown", "dropdowns"), some("yesno", "a yes or no", "yes or no questions"), some("file", "a file upload", "file uploads")].filter(Boolean);
  if (!parts.length) return "Text boxes, a dropdown, a yes or no, and file uploads.";
  const total = n("text") + n("dropdown") + n("yesno") + n("file");
  return `${total} thing${total === 1 ? "" : "s"}: ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}` : parts[0]}.`;
}
/** The Mac said no to the microphone or to speech recognition, or there is none here (typed: the real beta in a browser):
 *  Aide hears nothing, so it asks for typed words */
export const mustType = (): boolean => { const p = permissions(); return p.typed === true || [p.microphone, p.speech].some((x) => x === "denied" || x === "restricted"); };
/** A line of Aide's as it is said to a user who types: it never asks them to hold the key or to say something */
export function typing(line: string): string {
  if (!line || !mustType()) return line;
  return line.replace(/(Say: [^.?!]+[.?!]) Hold the right Command key, talk, then let go\./g, "$1")
    .replace(/\bJust hold the Command key and say:/g, "Just type:")
    .replace(/\b([Hh])old the right Command key,? and say:/g, (_, h) => (h === "H" ? "Type:" : "type:"))
    .replace(/Hold the right Command key, talk, then let go\./g, "Type it to me.")
    .replace(/Hold the right Command key and talk\./g, "Type it to me.")
    .replace(/hold the right Command key, say what you need, then let go/g, "type what you need")
    .replace(/Hold the (?:right Command )?key and (?:tell me|say it whenever)/g, (x) => (/whenever/.test(x) ? "Type it whenever" : "Type it to me"))
    .replace(/Keep the key down while you say the words, then let go\./g, "Type the words, then press Return.")
    .replace(/To bring me back, hold the right Command key and say: I did it\. Or click the pen and type it\./g, "To bring me back, click the pen on my card and type: I did it.")
    .replace(/Hold the right Command key, then let go\./g, "Click the pen on my card.")
    .replace(/at the moment the right Command key is pressed/g, "at the moment you send your words")
    .replace(/at the moment you press the key/g, "at the moment you send your words").replace(/when you press the key/g, "when you send your words")
    .replace(/, the pen, or Command to open/g, " or the pen to open")
    .replace(/, I heard you well\./g, ".").replace(/^to check that I hear you, and to remember you/, "to remember you").replace(/\byou say (it|what)\b/g, "you type $1").replace(/\bto say\b/g, "to type")
    .replace(/(^|[.?!:,] |\bor |\bor just )([Ss])ay\b(?! you want)/g, (_, a, s) => `${a}${s === "S" ? "Type" : "type"}`);
}
/** When each thing a line names is named, in ms from its start: the page lights them in turn. */
export function cuesOf(key: string, line: string, ms: number): { id: string; ms: number }[] {
  const [id, view] = key.split("/"), want = stepWords().find((x) => x.id === id)?.cues?.[view] ?? {};
  // without capitals: a line may begin a sentence with these words, or not ("Text boxes, ...", "because only you press")
  return Object.entries(want).map(([k, words]) => ({ id: k, at: line.toLowerCase().indexOf(words.toLowerCase()) })).filter((c) => c.at >= 0)
    .map((c) => ({ id: c.id, ms: Math.round((c.at / Math.max(1, line.length)) * ms) }));
}
/** How long Aide speaks a line, when nobody has measured it (its own recordings: 60 to 70 ms a letter) */
export const lineMs = (line: string) => (line ? Math.max(1200, 400 + line.length * 64) : 0);
/** Reading the project list takes seconds on a Mac with many chats (src/claude-projects.ts), and Aide hears nothing meanwhile:
 *  a list that was slow to read is used for a minute. A quick one is read again every time. */
let slow: { home: string; until: number; list: Folder[] } | null = null;
export function onNow(): Folder[] {
  const home = AIDE_HOME(), t0 = Date.now();
  if (slow && slow.home === home && t0 < slow.until) return slow.list;
  const list = folders(), t1 = Date.now();
  slow = t1 - t0 > 300 ? { home, until: t1 + 60_000, list } : null;
  return list;
}
/** The Designer's marks, when the user chose color instead of the underline the table's line names */
export const COLORED = "The Designer colored each one, the way you chose.";
/** Aide's line where the first run is now. */
export function line(s = step()): string | null {
  if (!s) return null;
  const key = keyOf(s);
  if (s.say && s.say_for === key) return s.say;
  if (key === "yours/t2" && s.mark === "color") return COLORED;
  return lineOf(s.step, s.view ?? "", s.name ?? "");
}

/** The page writes this file too (cc/firstrun.py, the same lock file): one side at a time reads, changes and writes, else
 *  a write made in between is lost. A lock left by a process that died is taken over, and nobody waits more than 2 seconds. */
function locked<T>(work: () => T): T {
  const lock = stateFile() + ".lock", until = Date.now() + 2000;
  let held = false;
  try { mkdirSync(meDir(), { recursive: true }); } catch {}
  while (!held && Date.now() < until) {
    try { closeSync(openSync(lock, "wx")); held = true; }
    catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { force: true }); } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { return work(); } finally { if (held) try { rmSync(lock, { force: true }); } catch {} }
}

function writeState(patch: Record<string, unknown>) {
  try {
    let cur: any;
    try { cur = JSON.parse(readFileSync(stateFile(), "utf8")); } catch { if (!fresh()) return; cur = { step: "voice" }; }
    mkdirSync(meDir(), { recursive: true });
    writeFileSync(stateFile() + ".aide.tmp", JSON.stringify({ ...cur, ...patch }, null, 1) + "\n");
    renameSync(stateFile() + ".aide.tmp", stateFile());
  } catch {}
}

/** Moves from one place to the next, only when the first run is still at `from` (the page may have moved it meanwhile).
 *  more: what is kept with it. more.say is Aide's own line for the new place. */
export function move(from: string, to: string, more: Partial<Step> = {}, how: How = "user"): boolean {
  return locked(() => moveNow(from, to, more, how));
}
function moveNow(from: string, to: string, more: Partial<Step>, how: How): boolean {
  const s = step();
  if (!s || keyOf(s) !== from || (how === "auto" && halted(s))) return false;
  to = placed(to);
  const [id, view] = to.split("/");
  const kept = enter(s, to, how);
  if (!kept) return false;
  writeState({ missed: undefined, say: undefined, ...kept, ...more, say_for: more.say ? to : undefined, step: id, view: view || undefined });
  return true;
}
/** Inside the last step the job says where the page is (src/first-job.ts "move"): the picks, the job, its end, or "done",
 *  which ends the first run. Any order: the user may start again or try another. false outside that step. */
export function startView(view: string): boolean {
  return locked(() => startViewNow(view));
}
function startViewNow(view: string): boolean {
  const s = step();
  if (s?.step !== "start" || !["", "pick", "job", "end", "done"].includes(view)) return false;
  view ||= "pick"; // the step has no line before the picks
  if (view === (s.view ?? "")) return true;
  const over = view === "done";
  writeState({ missed: undefined, say: undefined, say_for: undefined, step: over ? "done" : "start", view: over ? undefined : view || undefined,
    ...(over ? { done_at: new Date().toISOString() } : {}) });
  return true;
}
/** Something kept with the place the first run is at, without moving. */
export function keep(at: string, more: Partial<Step>) { locked(() => { const s = step(); if (s && keyOf(s) === at) writeState(more); }); }

export const permissions = (): any => { try { return JSON.parse(readFileSync(join(meDir(), "permissions.json"), "utf8")); } catch { return {}; } };
/** The welcome page's black opening and its voice step: Aide's card is not on screen. Not for longer than ten minutes: a page
 *  that was closed must not leave a Mac with no Aide to see. */
export function solo(s = step()): boolean {
  if (s?.step !== "voice" || s.left_at || !existsSync(stateFile())) return false;
  return Date.now() - (Date.parse(s.opened_at ?? s.started_at ?? "") || 0) < 24 * 60 * 60_000;  // a page left open stays on its first screen
}
/** When this Aide started: a restart asked before that is the one it came back from. */
const BOOT = Date.now() - process.uptime() * 1000;
/** The two switches are on and Aide is back: on to the fish check. "Quit & Reopen" restarts the Mac app only: Screen Recording
 *  reads true once that app is back, and no restart of Aide is asked for. A restart that is asked for and has not happened yet
 *  is waited for. Back, but still not allowed: only back_at is written, and the page says what to do. True when it moved. */
export function resumeAfterRestart(boot = BOOT): boolean {
  const s = step();
  if (!s || halted(s) || s.step !== "see" || !["", "ax", "scr", "reopen"].includes(s.view ?? "")) return false;
  const asked = s.restart_asked_at && !s.back_at ? Date.parse(s.restart_asked_at) : 0;
  if (asked > boot || !(asked || s.view === "scr" || s.view === "reopen")) return false;
  const back_at = new Date().toISOString();
  if (permissions().screen !== true) { if (asked) keep(keyOf(s), { back_at }); return false; }
  if (move(keyOf(s), "see/fish", { back_at }, "auto")) return true;
  if (!s.back_at) keep(keyOf(s), { back_at }); // the user went back to look at this stop: it stays
  return false;
}

const keyFile = () => join(meDir(), "first-run-key.json");
/** The page shows Listening while the talk key is down: Aide notes the press and the release. On the voice step the Mac app
 *  does it (helper Perms.swift): the microphone is not allowed yet, so Aide hears of no press. */
export function keyHeld(held: boolean) {
  const s = step();
  if (!s || s.step === "voice") return;
  try { mkdirSync(meDir(), { recursive: true }); writeFileSync(keyFile(), JSON.stringify({ held, at: new Date().toISOString() })); } catch {}
}
/** The black opening screen is over (the page notes it, or the talk key was pressed since it came up), and the key is let go. */
export function opened(): boolean {
  const s = step();
  let k: any = null;
  try { k = JSON.parse(readFileSync(keyFile(), "utf8")); } catch {}
  const at = Date.parse(k?.at) || 0;
  if (k?.held && Date.now() - at < 60_000) return false;
  return !!s?.opened_at || (!!k && at >= (Date.parse(s?.started_at ?? "") || 0));
}

// ---------------------------------------------------------------- what the card shows

/** The card at one place. title: what Aide does now. why: the small "Why" line. pack: the project tab on the card.
 */
export type Look = { icon: string; title: string; why: string; pack?: string | null; hint?: "big"; /** what the row says is finished */ over?: boolean };
const tour = (n: number, what: string, why: string): Look => ({ icon: "cursorarrow.rays", title: `Tour, ${n} of 3: ${what}`, why, pack: "Aide" });
const LOOKS: Record<string, Look> = {
  "paused": { icon: "pause.fill", title: "Paused", why: "press Resume on the page", over: true },
  "name/": { icon: "person.fill", title: "Asking your name", why: "to check that I hear you, and to remember you" },
  "name/hi": { icon: "brain", title: "Saved your name to memory", why: "so you never have to tell me twice" },
  "see/": { icon: "eye", title: "Asking to see your screen", why: "so I can look at the same thing as you" },
  "see/ax": { icon: "accessibility", title: "Waiting for the Accessibility switch", why: "so I can read the words and click" },
  "see/scr": { icon: "rectangle.dashed.badge.record", title: "Waiting for the Screen Recording switch", why: "so I can see pictures and buttons" },
  "see/reopen": { icon: "arrow.clockwise", title: "Waiting for your click", why: "so I start again with the new switch" },
  "see/fish": { icon: "eye", title: "Checking that I see your screen", why: "I look only when you press the key" },
  "see/sodo": { icon: "eye", title: "Checking that I see it too", why: "so you can check it yourself" },
  "see/esc": { icon: "hand.raised.fill", title: "Waiting for you to close me", why: "so you know how to put me away" },
  "see/back": { icon: "ear", title: "Waiting for you to bring me back", why: "so you know I am one key away" },
  "see/ready": { icon: "checkmark", title: "Everything is set up", why: "you can change any switch later", over: true },
  "project/": { icon: "brain", title: "Showing how I work", why: "your Claude Code thinks, I do the rest" },
  "project/sources": { icon: "tray.full", title: "Showing connected services", why: "what you connect, I can use" },
  "project/mem": { icon: "brain", title: "Showing your Claude Code memory", why: "you don't have to explain it again" },
  "project/tree": { icon: "person.2.fill", title: "Showing your agents", why: "you see who did what" },
  "project/kit": { icon: "square.grid.2x2.fill", title: "Showing my skills", why: "each one starts when you say its words" },
  "project/own": { icon: "list.bullet", title: "Showing what I add to it", why: "you can check and change it here" },
  "apply/": { icon: "globe", title: "Opening my own browser", why: "your logins and payment stay in yours" },
  "apply/asks": { icon: "list.bullet", title: "Counting what the form asks for", why: "so you know what it wants before you start" },
  "apply/go": { icon: "ear", title: "Waiting for you to say: Apply to this for me", why: "nothing starts before you say it" },
  "apply/fill": { icon: "pencil", title: "Filling the form with the Applier", why: "it only does this job, so I stay free for you" },
  "apply/filled": { icon: "hand.raised.fill", title: "Filled the example application", why: "only you press Submit" },
  "apply/facts": { icon: "brain", title: "Showing what I know about Kilnbook", why: "you tell your story once, not in every form" },
  "apply/skill": { icon: "list.bullet", title: "Showing each step I take", why: "so you know what happens after you say it" },
  "apply/own": { icon: "globe", title: "Showing you my own browser", why: "your cards and logins stay in yours" },
  "change/": { icon: "text.magnifyingglass", title: "Waiting for your change", why: "you can change any tool here" },
  "change/two": { icon: "arrow.triangle.branch", title: "Two agents are changing the tool", why: "you asked, they build", pack: "Aide" },
  "build/": { icon: "person.2.fill", title: "Running two agents at once", why: "they work side by side, you stay in charge", pack: "Aide" },
  "build/ask": { icon: "questionmark.bubble.fill", title: "Asking you the Designer's question", why: "it is your product, so you decide", pack: "Aide" },
  "build/chose": { icon: "arrow.turn.down.right", title: "Passing your answer to the Designer", why: "the Coder did not have to stop", pack: "Aide" },
  "build/half": { icon: "person.2.fill", title: "The Coder is done, the Designer is still working", why: "each one finishes in its own time", pack: "Aide" },
  "build/both": { icon: "tray.and.arrow.down.fill", title: "Moving it to Needs review", why: "nothing counts as done until you say so", pack: "Aide" },
  "yours/ready": { icon: "cursorarrow.rays", title: "Waiting for you to click Tour", why: "you see the change, not a message about it", pack: "Aide" },
  "yours/t1": tour(1, "the Coder's count", "you see the change, not the code"),
  "yours/t2": tour(2, "the Designer's marks", "it follows the answer you gave"),
  "yours/t3": tour(3, "try one", "you decide what changes in your answer"),
  "yours/t4": { icon: "ear", title: "Waiting for you to press Fix all", why: "you asked for it, so you try it" },
  "yours/gone": { icon: "checkmark", title: "Your change is in the tool", why: "this is how you change anything" },
  "yours/center": { icon: "square.grid.2x2.fill", title: "Showing the three finished jobs", why: "every job you give me is in one place", pack: "Aide" },
  "start/pick": { icon: "ear", title: "Waiting for your pick", why: "it is your project, so you pick" },
};
/** The card's row while a job of the last step is on the page: by its kind and phase (src/first-job*.ts) */
const row = (icon: string, title: string, why: string, over = false): Look => ({ icon, title, why, ...(over ? { over } : {}) });
const PICK = "it is your project, so you pick", ALONE = "you can say stop at any time", YOURS = "nothing is final until you say so";
const NEXT = row("ear", "Waiting for the next step", "say it, or say: that's all");
const JOB_LOOKS: Record<string, Look> = {
  "apply/program": row("ear", "Waiting for you to pick a program", "the same answers work for all of them"),
  "apply/which": row("ear", "Waiting for you to pick a project", PICK),
  "apply/things": row("tray.full", "Getting your things ready", "so I ask you less later"),
  "apply/finding": row("magnifyingglass", "Looking for your things", "only where you said yes"),
  "apply/latest": row("hand.raised.fill", "Waiting for you to check what I found", "so nothing old goes into a form"),
  "apply/missing": row("ear", "Waiting for you to show me the rest", "I ask only for what I could not find"),
  "apply/ready-things": row("checkmark", "Your things are ready", "I keep where they are, not a copy"),
  "apply/reading": row("doc.text", "Looking for your answers", "so I ask you less"),
  "apply/allow": row("hand.raised.fill", "Waiting for your permission", "I read only what you allow"),
  "apply/connect": row("hand.raised.fill", "Waiting for you to connect GitHub", "you can go on without it"),
  "apply/product": row("ear", "Waiting for you to pick a product", "one form is for one product"),
  "apply/ask": row("questionmark.bubble.fill", "Waiting for your answer", "I don't make answers up"),
  "apply/material": row("questionmark.bubble.fill", "Waiting for your answer", "skip any you like"),
  "apply/material-ready": row("checkmark", "Your application material is ready", "choose a program now or later"),
  "apply/opening": row("globe", "Opening the form in my browser", "your own windows stay as they are"),
  "apply/signin": row("hand.raised.fill", "Waiting for you to sign in", "I never type your password"),
  "apply/filling": row("pencil", "Filling the form", ALONE),
  "apply/ready": row("hand.raised.fill", "Waiting for you to press Submit", "only you send it"),
  "apply/sent": row("hand.raised.fill", "You pressed Submit", "you sent it yourself"),
  "apply/check": row("hand.raised.fill", "Waiting for you to check one answer", YOURS),
  "apply/done": row("checkmark", "Your answers are kept", "in Program Apply, inside each program. Nothing was sent", true),
  "fix/which": row("ear", "Waiting for you to attach a project", PICK),
  "fix/allow": row("hand.raised.fill", "Waiting for your permission", "I read only what you allow"),
  "fix/connect": row("hand.raised.fill", "Waiting for you to connect GitHub", "you can go on without it"),
  "fix/reading": row("doc.text", "Reading your project", "so I suggest what fits it"),
  "fix/suggest": row("person.2.fill", "Waiting for your yes to these agents", "nothing is created without it"),
  "fix/words": row("ear", "Waiting for you to ask", "agents do the work, in this project's own tab"),
  "fix/working": row("pencil", "Working in your project", ALONE),
  "fix/look": row("hand.raised.fill", "Waiting for you to keep or undo it", YOURS),
  "fix/next": NEXT,
  "fix/done": row("checkmark", "Finished for now", "kept changes are in your files, nothing was published", true),
  "build/words": row("ear", "Waiting for your idea", "pick one, or say your own"),
  "build/where": row("questionmark.bubble.fill", "Waiting for your answer", "both ways, you just say it"),
  "build/making": row("hammer.fill", "Making a tab and a skill", ALONE),
  "build/made": row("square.grid.2x2.fill", "Showing you the new tab", "so you see where it lives"),
  "build/add": row("ear", "Waiting for your first idea", "one sentence adds a card"),
  "build/done": row("checkmark", "Added your card", "the skill is saved", true),
  "build/working": row("pencil", "Making one small change", ALONE),
  "build/look": row("hand.raised.fill", "Waiting for you to keep or undo it", YOURS),
  "build/next": NEXT,
};
/** Something new in a folder of its own (job.where "own"): a first version, then changes like in any project */
const OWN_LOOKS: Record<string, Look> = {
  "build/words": row("ear", "Waiting for you to say what to make", "I give the work to agents"),
  "build/making": row("pencil", "Building the first version", ALONE),
  "build/made": row("ear", "Waiting for your first change", "the first version is open"),
  "build/done": row("checkmark", "Finished for now", "it is in your projects", true),
};
function jobLook(): Look | null {
  try {
    const j = JSON.parse(readFileSync(join(meDir(), "first-job.json"), "utf8"));
    if (j.phase === "failed") return row("xmark", j.error === "Okay, I stopped it." ? "Stopped" : "Could not finish that", "you can start again", true);
    // after Submit the row says what really happened: the sample walk's form goes nowhere
    if (j.kind === "apply" && j.web?.sent && (j.phase === "sent" || j.phase === "done")) {
      const practice = process.env.AIDE_SAMPLE_MAC === "1";
      return j.phase === "sent" ? row("hand.raised.fill", "You pressed Submit", practice ? "practice: nothing was sent" : "you sent it yourself")
        : row("checkmark", practice ? "Practice done" : "Application sent", practice ? "nothing was sent" : "your answers are kept in Program Apply", true);
    }
    if (j.kind === "apply" && j.form?.some((f: any) => f.state === "working") && j.phase === "check") return row("pencil", "Making one answer shorter", ALONE);
    return (j.where === "own" ? OWN_LOOKS[`${j.kind}/${j.phase}`] : undefined) ?? JOB_LOOKS[`${j.kind}/${j.phase}`] ?? null;
  } catch { return null; }
}
/** Places whose row changes while Aide is there: with the job's phase, or with the box that is being filled */
export const LIVE = new Set(["start/job", "start/end", "apply/fill"]);
/** How far the example form is filled, as the page says it */
const filling = () => { const f = page().fill; return f && f.n > 0 && f.total >= f.n ? f : null; };
/** The card's look at a place. While a job is on the page (start/job, start/end) it follows the job's kind and phase. */
export function lookOf(key: string): Look | null {
  if (key === "start/job" || key === "start/end") return jobLook();
  const f = key === "apply/fill" ? filling() : null, l = LOOKS[key];
  if (l && key === "see/ready" && switchOff()) return { ...l, title: "Set up, with a switch off", why: "the screen shows what is on and what is off" };
  if (l && mustType()) return { ...l, title: typing(f ? `Filling the form, ${f.n} of ${f.total}` : l.title), why: typing(l.why), hint: undefined };
  return f ? { ...l, title: `Filling the form, ${f.n} of ${f.total}` } : l ?? null;
}

/** The played role cards under Aide's card, in the shape of the real ones (coworker.ts RoleBox). No model runs for them: the
 *  badge that names a real role's model says "Example". */
export type ExampleCard = { id: string; pack: string; role: string; title: string; state: "run" | "done" | "ask"; model: string; reply: string; gather: boolean;
  steps: { id: string; kind: "tool"; icon: string; title: string; count: number; details: string[]; state: "run" | "done" }[];
  asks?: boolean; listening?: boolean; context?: string; answer?: string; unheard?: boolean; hear?: { key: string; tour: boolean } };
export const EXAMPLE = "example-";
/** The row ids behind the example cards' own buttons start with this; the role follows (the Coder's Hear, the Designer's Tour) */
export const EXAMPLE_ROW = "example-review";
/** The tool lines on the example cards, and what a finished one says about its report */
const USED: Record<string, [string, string][]> = {
  Coder: [["sf:doc.text", "Read the sample answer"], ["sf:pencil", "Edited the tool's code"], ["sf:checkmark", "Tested Fix all"]],
  Designer: [["sf:eye", "Looked at the answer on screen"], ["sf:pencil", "Drew the marks and the button"], ["sf:eye", "Checked the new look"]],
};
const REPORTS: Record<string, string> = {
  Coder: "Done. Press Hear for my report.",
  Designer: "Done. You can see this one, so press Tour.",
};
export function exampleCards(key: string, s = step()): ExampleCard[] {
  const card = (role: string, title: string, icon: string, doing: string, more: Partial<ExampleCard> = {}, pack = "Aide"): ExampleCard => ({
    id: EXAMPLE + role.toLowerCase(), pack, role, title, state: "run", model: "Example", gather: false,
    steps: [...(USED[role] ?? []).slice(0, more.state === "done" ? undefined : 1).map(([i, t], n) => ({ id: `used${n}`, kind: "tool" as const, icon: i, title: t, count: 1, details: [], state: "done" as const })),
      ...(doing ? [{ id: "now", kind: "tool" as const, icon: `sf:${icon}`, title: doing, count: 1, details: [], state: more.state && more.state !== "run" ? "done" as const : "run" as const }] : [])],
    reply: more.state === "done" ? REPORTS[role] ?? "" : "", ...more });
  const coder = (doing: string, more = {}) => card("Coder", "Find the AI signals", "chevron.left.forwardslash.chevron.right", doing, more);
  const designer = (doing: string, more = {}) => card("Designer", "Design how they are marked", "paintpalette.fill", doing, more);
  const waits = { state: "done" as const, unheard: true }, over = { state: "done" as const };
  // as in the app: a report has Hear, and one that can be seen on screen has Tour (helper HearButtons)
  const hear = { key: `${EXAMPLE_ROW}-coder`, tour: false }, tour = { key: `${EXAMPLE_ROW}-designer`, tour: true };
  const marking = `${s?.mark === "color" ? "Coloring" : s?.mark === "other" ? "Marking" : "Underlining"} each signal`, answer = s?.answer ?? "";
  switch (key) {
    case "apply/fill": return [card("Applier", "Fill the YC application", "doc.text", filling()?.label ?? "Reading the questions", {}, "")];
    case "apply/filled": case "apply/own": return [card("Applier", "Fill the YC application", "doc.text", "", { state: "done" }, "")];
    case "change/two": return [coder("Finding AI-sounding words"), designer("Drawing the button")];
    case "yours/t4": case "yours/gone": return [coder("", { ...over, hear }), designer("", { ...over, hear: tour })];
    case "build/": return [coder("Looking for long dashes and filler words"), designer("Drawing two ways to mark a signal")];
    case "build/ask": return [coder("Looking for long dashes and filler words"), designer("Drawing two ways to mark a signal", { state: "ask", asks: true,
      context: "I can color the words, or put a line under them.", reply: "How should I mark an AI signal in your answer?", listening: true })];
    case "build/chose": return [coder("Testing Fix all"), designer(marking, { answer })];
    case "build/half": return [coder("Testing Fix all", waits), designer(marking, { answer })];
    case "build/both": case "yours/ready": return [coder("", { ...waits, hear }), designer("", { ...waits, hear: tour })];
    case "yours/center": return [card("Applier", "Fill the YC application", "doc.text", "", over, ""), coder("", over), designer("", over)];
  }
  return [];
}
