// First run (first-version spec 3, 5, 8.5): what Aide's card says while the user walks the welcome page in Command Center
// (command-center cc/welcome.html). The page keeps where the user is in <Aide home>/me/first-run.json; the card follows
// it with one line per step, written only when the step changes, so it never covers a real answer. Spoken lines and
// the two paths' talk are Aide's side of the first run (overnight job J5): they read the same file.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { journal, meDir, projectsDir } from "./aide-paths.js";

export const stateFile = () => join(meDir(), "first-run.json");

function fresh(): boolean {
  try { if (statSync(journal()).size > 0) return false; } catch {}
  // the built-in Fundraising example and the demo project are Aide's own, not the user's work
  try { return !readdirSync(projectsDir()).some((d) => !["fundraising", "demo-command-center"].includes(d) && existsSync(join(projectsDir(), d, "project.json"))); } catch { return true; }
}

export type Step = { step: string; path?: string; view?: string; say?: string; restart_asked_at?: string; back_at?: string };

/** The welcome page's step, or null when the first run is over (or never was: a home Aide already worked in). */
export function step(): Step | null {
  try {
    const s = JSON.parse(readFileSync(stateFile(), "utf8"));
    if (!s?.step || s.step === "done") return null;
    return CUT.includes(s.step) ? { ...s, step: "yours", view: undefined, say: undefined } : s;
  } catch { return fresh() ? { step: "voice" } : null; }
}

/** The four steps' words (command-center/cc/firstrun-steps.json): the one place Aide's lines and the welcome page's lines live. */
export type StepWords = { id: string; name: string; say: string; under?: string; note?: string; example?: boolean; url?: string; board?: string; views?: Record<string, string> };
const STEPS_FILE = fileURLToPath(new URL("../command-center/cc/firstrun-steps.json", import.meta.url));
export const stepWords = (): StepWords[] => { try { return JSON.parse(readFileSync(STEPS_FILE, "utf8")).steps ?? []; } catch { return []; } };
/** Ids earlier first runs used: still found in a home's file, they mean the step that took their place. */
const OLD: Record<string, string> = { welcome: "voice", projects: "voice", ask: "key" };
/** Steps cut from the 13-step run: a home stopped on one of them is at the last step now. */
const CUT = ["fundraising", "answers", "apply", "fill", "coach", "dash", "roles", "review", "tour"];
export const stepId = (id: string) => OLD[id] ?? id;

/** Aide's line for this step (inside a step, for the view the page follows), or null. */
export function lineOf(id: string, view = ""): string | null {
  const w = stepWords().find((x) => x.id === stepId(id));
  if (!w) return null;
  return (view && w.views?.[view]) || w.say;
}

/** The card's line for that step. */
export function line(s = step()): string | null {
  return s ? lineOf(s.step, s.view ?? "") : null;
}

const writeState = (patch: Record<string, unknown>) => {
  try {
    const cur = JSON.parse(readFileSync(stateFile(), "utf8"));
    mkdirSync(meDir(), { recursive: true });
    writeFileSync(stateFile() + ".tmp", JSON.stringify({ ...cur, ...patch }, null, 1) + "\n");
    renameSync(stateFile() + ".tmp", stateFile());
  } catch {}
};

/** "Restart Aide" on the see step: the page wrote restart_asked_at before the restart. The first time Aide is up after it, the
 *  page moves on by itself to the key step and Aide says "I'm back." (src/first-run-talk.ts watch). Returns true when it moved. */
export function resumeAfterRestart(): boolean {
  const s = step();
  if (!s || stepId(s.step) !== "see" || !s.restart_asked_at || s.back_at) return false;
  writeState({ step: "key", view: undefined, back_at: new Date().toISOString() });
  return true;
}

/** Moves the page from one step to the next (only if it is still on `from`): what saying "Let's apply this" does. */
export function advance(from: string, to: string): boolean {
  const s = step();
  if (!s || stepId(s.step) !== from) return false;
  writeState({ step: to, view: undefined, say: undefined });
  return true;
}

/** The key step shows Listening on the page's key while the right Command key is down: written at the press and the release,
 *  and only while that step is on. */
export function keyHeld(held: boolean) {
  const s = step();
  if (!s || stepId(s.step) !== "key") return;
  try {
    mkdirSync(meDir(), { recursive: true });
    writeFileSync(join(meDir(), "first-run-key.json"), JSON.stringify({ held, at: new Date().toISOString() }));
  } catch {}
}

/** Calls show(line) at start and whenever the step changes, until the first run is done. */
export function follow(show: (line: string) => void, everyMs = 2000): () => void {
  let last = "";
  resumeAfterRestart();
  const tick = () => {
    const s = step();
    const key = s ? `${s.step}/${s.view ?? ""}/${s.path ?? ""}` : "done";
    if (key === last) return;
    last = key;
    const l = line(s);
    if (l) show(l);
    if (!s) clearInterval(t);
  };
  const t = setInterval(tick, everyMs);
  tick();
  return () => clearInterval(t);
}
