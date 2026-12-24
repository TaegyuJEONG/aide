// First run (first-version spec 3, 5, 8.5): the state of the eight steps, and what Aide's card shows at each place in them.
// The welcome page (command-center cc/welcome.html, cc/firstrun.py) and Aide share one file, <Aide home>/me/first-run.json:
//   {step, view, name, say, say_for, mark, answer, missed, ...}
// step: voice, name, see, project, apply, change, build, yours, done. view: the place inside a step ("" is its first line).
// Both sides read the file again before they write it, and nobody moves backwards. The words are in
// command-center/cc/firstrun-steps.json, and nowhere else. What Aide says and does is src/first-run-talk.ts.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AIDE_HOME, journal, meDir, projectsDir } from "./aide-paths.js";
import { folders, type Folder } from "./user-projects.js";

export const stateFile = () => join(meDir(), "first-run.json");

function fresh(): boolean {
  try { if (statSync(journal()).size > 0) return false; } catch {}
  // the built-in Program Apply example and the demo project are Aide's own, not the user's work
  try { return !readdirSync(projectsDir()).some((d) => !["fundraising", "demo-command-center"].includes(d) && existsSync(join(projectsDir(), d, "project.json"))); } catch { return true; }
}

export type Step = { step: string; path?: string; view?: string; name?: string; /** a line of Aide's own for one place (say_for), instead of the table's */ say?: string; say_for?: string;
  /** the Designer's question: what the user chose, and their own words */ mark?: Mark; answer?: string; /** who took the user's first request */ who?: string;
  /** how often the words did not fit at this place: the page may offer "Skip for now" */ missed?: number;
  started_at?: string; opened_at?: string; restart_asked_at?: string; back_at?: string };
export type Mark = "underline" | "color" | "any" | "other";

/** Ids of earlier first runs, still found in a home's file: the step that took their place. */
const OLD: Record<string, string> = { welcome: "voice", projects: "voice", ask: "see", key: "see",
  ...Object.fromEntries(["fundraising", "answers", "fill", "coach", "dash", "roles", "review", "tour"].map((s) => [s, "project"])) };
export const stepId = (id: string) => OLD[id] ?? id;

/** Where the first run is, or null when it is over (or never was: a home Aide already worked in). */
export function step(): Step | null {
  try {
    const s = JSON.parse(readFileSync(stateFile(), "utf8"));
    if (!s?.step || s.step === "done") return null;
    return OLD[s.step] ? { ...s, step: OLD[s.step], view: undefined, say: undefined } : s;
  } catch { return fresh() ? { step: "voice" } : null; }
}
/** "step/view": the name of a place in the first run */
export const keyOf = (s: { step: string; view?: string }) => `${s.step}/${s.view ?? ""}`;

export type StepWords = { id: string; name: string; say: string; example?: boolean; hear?: string; views?: Record<string, string> };
const STEPS_FILE = fileURLToPath(new URL("../command-center/cc/firstrun-steps.json", import.meta.url));
export const stepWords = (): StepWords[] => { try { return JSON.parse(readFileSync(STEPS_FILE, "utf8")).steps ?? []; } catch { return []; } };

/** The table's line for a place, or null. */
export function lineOf(id: string, view = "", name = step()?.name ?? ""): string | null {
  const w = stepWords().find((x) => x.id === stepId(id));
  if (!w) return null;
  return ((view && w.views?.[view]) || w.say).replace(/ ?\[your name\]/g, name ? ` ${name}` : "");
}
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
/** With no Claude Code project on this Mac there are none to name: this one line stands in for the table's. */
export const NO_PROJECTS = "Now your own work. I don't see a Claude Code project on this Mac yet, so let's start one. Hold the key, and tell me what you want to build.";

/** Aide's line where the first run is now. */
export function line(s = step()): string | null {
  if (!s) return null;
  const key = keyOf(s);
  if (s.say && s.say_for === key) return s.say;
  if (key === "yours/folders" && !onNow().length) return NO_PROJECTS;
  return lineOf(s.step, s.view ?? "", s.name ?? "");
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
export function move(from: string, to: string, more: Partial<Step> = {}): boolean {
  const s = step();
  if (!s || keyOf(s) !== from) return false;
  const [id, view] = to.split("/");
  writeState({ missed: undefined, say: undefined, ...more, say_for: more.say ? to : undefined, step: id, view: view || undefined });
  return true;
}
/** Something kept with the place the first run is at, without moving. */
export function keep(at: string, more: Partial<Step>) { const s = step(); if (s && keyOf(s) === at) writeState(more); }

const permissions = (): any => { try { return JSON.parse(readFileSync(join(meDir(), "permissions.json"), "utf8")); } catch { return {}; } };
/** The welcome page's black opening and its voice step: Aide's card is not on screen. Not for longer than ten minutes: a page
 *  that was closed must not leave a Mac with no Aide to see. */
export function solo(s = step()): boolean {
  if (s?.step !== "voice" || !existsSync(stateFile())) return false;
  return Date.now() - (Date.parse(s.opened_at ?? s.started_at ?? "") || 0) < 10 * 60_000;
}
/** When this Aide started: a restart asked before that is the one it came back from. */
const BOOT = Date.now() - process.uptime() * 1000;
/** The two switches are on and Aide is back: on to the fish check. "Quit & Reopen" restarts the Mac app only: Screen Recording
 *  reads true once that app is back, and no restart of Aide is asked for. A restart that is asked for and has not happened yet
 *  is waited for. Back, but still not allowed: only back_at is written, and the page says what to do. True when it moved. */
export function resumeAfterRestart(boot = BOOT): boolean {
  const s = step();
  if (!s || s.step !== "see" || !["", "ax", "scr"].includes(s.view ?? "")) return false;
  const asked = s.restart_asked_at && !s.back_at ? Date.parse(s.restart_asked_at) : 0;
  if (asked > boot || !(asked || s.view === "scr")) return false;
  const back_at = new Date().toISOString();
  if (permissions().screen !== true) { if (asked) keep(keyOf(s), { back_at }); return false; }
  return move(keyOf(s), "see/fish", { back_at });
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

/** The card at one place. title: what Aide does now. why: the small "Why" line. pack: the project tab on the card. */
export type Look = { icon: string; title: string; why: string; pack?: string | null; hint?: "big" };
const PA = "Program Apply";
const LOOKS: Record<string, Look> = {
  "name/": { icon: "person.fill", title: "Asking your name", why: "to check that I hear you, and to remember you", hint: "big" },
  "name/hi": { icon: "brain", title: "Saved your name to memory", why: "so you never have to tell me twice" },
  "see/": { icon: "gearshape.fill", title: "Opening System Settings", why: "so I can look at the same thing as you" },
  "see/ax": { icon: "accessibility", title: "Waiting for the Accessibility switch", why: "so I can read the words and click" },
  "see/scr": { icon: "rectangle.dashed.badge.record", title: "Waiting for the Screen Recording switch", why: "so I can see pictures and buttons" },
  "see/fish": { icon: "eye", title: "Checking that I see your screen", why: "I look only when you press the key" },
  "see/sodo": { icon: "eye", title: "Showing you what I saw", why: "so you can check it yourself" },
  "project/": { icon: "square.stack.3d.up.fill", title: "Showing you Program Apply", why: "a project keeps its own roles, memory and skills", pack: PA },
  "project/memory": { icon: "brain", title: "Opening the project's memory", why: "so you tell your story once, not in every form", pack: PA },
  "project/skills": { icon: "wand.and.stars", title: "Showing the project's skills", why: "one sentence starts the whole job", pack: PA },
  "apply/": { icon: "doc.text", title: "Opened an example application", why: "to show the work without sending anything", pack: PA },
  "apply/fill": { icon: "pencil", title: "Filling the form with the Applier", why: "so you check answers instead of typing them", pack: PA },
  "apply/filled": { icon: "hand.raised.fill", title: "Filled the example application", why: "only you press Submit", pack: PA },
  "change/": { icon: "text.magnifyingglass", title: "Pointing at a long dash", why: "readers often take it as a sign of AI writing", pack: PA },
  "change/two": { icon: "arrow.triangle.branch", title: "Starting two jobs", why: "so two agents can work at the same time", pack: "Aide" },
  "build/": { icon: "person.2.fill", title: "Running two agents at once", why: "they work side by side, you stay in charge", pack: "Aide" },
  "build/ask": { icon: "questionmark.bubble.fill", title: "Asking you the Designer's question", why: "it is your product, so you decide", pack: "Aide" },
  "build/chose": { icon: "arrow.turn.down.right", title: "Passing your answer to the Designer", why: "the Coder did not have to stop", pack: "Aide" },
  "build/half": { icon: "person.2.fill", title: "The Coder is done, the Designer is still working", why: "each one finishes in its own time", pack: "Aide" },
  "build/both": { icon: "tray.and.arrow.down.fill", title: "Moving it to Needs review", why: "nothing counts as done until you say so", pack: "Aide" },
  "yours/": { icon: "hand.raised.fill", title: "Waiting for your review", why: "agents do the work, you decide", pack: "Aide" },
  "yours/t1": { icon: "cursorarrow.rays", title: "Tour, 1 of 4: the Coder's count", why: "you see the change, not the code", pack: "Aide" },
  "yours/t2": { icon: "cursorarrow.rays", title: "Tour, 2 of 4: the Designer's marks", why: "it follows the answer you gave", pack: "Aide" },
  "yours/t3": { icon: "cursorarrow.rays", title: "Tour, 3 of 4: try one", why: "you decide what changes in your answer", pack: "Aide" },
  "yours/t4": { icon: "cursorarrow.rays", title: "Tour, 4 of 4: the rest", why: "it only cuts or rewords, it adds nothing", pack: "Aide" },
  "yours/gone": { icon: "checkmark", title: "Finished your change", why: "this is how you change anything in your project", pack: "Aide" },
  "yours/folders": { icon: "ear", title: "Waiting for your first job", why: "you say what you want, I find who does it" },
};
/** The card's look at a place. "build/half" is a moment inside build/chose, not a view. */
export function lookOf(key: string, s = step()): Look | null {
  if (key === "yours/go") return { icon: "person.2.fill", title: `Put the ${s?.who || "Builder"} on your job`, why: "you never have to pick the roles yourself" };
  return LOOKS[key] ?? null;
}

/** The played role cards under Aide's card, in the shape of the real ones (coworker.ts RoleBox). No model runs for them: the
 *  badge that names a real role's model says "Example". */
export type ExampleCard = { id: string; pack: string; role: string; title: string; state: "run" | "done" | "ask"; model: string; reply: string; gather: boolean;
  steps: { id: string; kind: "tool"; icon: string; title: string; count: number; details: string[]; state: "run" | "done" }[];
  asks?: boolean; listening?: boolean; context?: string; answer?: string; unheard?: boolean; hear?: { key: string; tour: boolean } };
export const EXAMPLE = "example-";
/** The row id behind the Designer card's Tour, Tell me and Skip buttons */
export const EXAMPLE_ROW = "example-review";
export function exampleCards(key: string, s = step()): ExampleCard[] {
  const card = (role: string, title: string, icon: string, doing: string, more: Partial<ExampleCard> = {}, pack = "Aide"): ExampleCard => ({
    id: EXAMPLE + role.toLowerCase(), pack, role, title, state: "run", model: "Example", reply: "", gather: false,
    steps: doing ? [{ id: "now", kind: "tool", icon: `sf:${icon}`, title: doing, count: 1, details: [], state: more.state && more.state !== "run" ? "done" : "run" }] : [], ...more });
  const coder = (doing: string, more = {}) => card("Coder", "Find the AI signals", "chevron.left.forwardslash.chevron.right", doing, more);
  const designer = (doing: string, more = {}) => card("Designer", "Design how they are marked", "paintpalette.fill", doing, more);
  const waits = { state: "done" as const, unheard: true };
  const marking = `${s?.mark === "color" ? "Coloring" : s?.mark === "other" ? "Marking" : "Underlining"} each signal`, answer = s?.answer ?? "";
  switch (key) {
    case "apply/fill": return [card("Applier", "Fill the YC application", "doc.text", "Reading the questions", {}, PA)];
    case "apply/filled": return [card("Applier", "Fill the YC application", "doc.text", "", { state: "done" }, PA)];
    case "change/two": return [coder("Reading the answers"), designer("Reading the form")];
    case "build/": return [coder("Looking for long dashes and filler words"), designer("Drawing two ways to mark a signal")];
    case "build/ask": return [coder("Looking for long dashes and filler words"), designer("Drawing two ways to mark a signal", { state: "ask", asks: true,
      context: "I can color the words, or put a line under them.", reply: "How should I mark an AI signal in your answer?", listening: true })];
    case "build/chose": return [coder("Testing Fix all"), designer(marking, { answer })];
    case "build/half": return [coder("Testing Fix all", waits), designer(marking, { answer })];
    case "build/both": case "yours/": return [coder("", waits), designer("", { ...waits, hear: { key: EXAMPLE_ROW, tour: true } })];
  }
  return [];
}
