// Skill engine: matches what was said against the skills, and if one fits, runs it right away without AI (architecture section 9 ③ "skills first").
// Each skill has two pieces:
//   skills/<이름>/SKILL.md   Agent Skills format (name, description) + the intents (speech patterns) and priority we added
//   src/skills/<이름>.ts      execution code: run(ctx, intent, text), optionally when(state)
// If no skill fits, null → passes on to the original flow (brain).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import * as memory from "../aide-memory.js";
import { core } from "./utterance.js";
import { L } from "../lang.mjs";

export type List = { title?: string; items: string[]; selected?: number };
/** Values added to the box (data/ui.json). null removes them. */
export type Step = { text: string; state: "run" | "done" | "fail"; icon?: string }; // icon: image address from src/icons.ts
export type UiPatch = {
  pack?: string | null;
  role?: string | null;
  list?: List | null;
  receipt?: string | null;
  steps?: Step[] | null; // Work steps shown in the box (things that run in the background, like a deploy)
  rec?: { started: number; count: number; steps: { text: string; icon: string }[] } | null; // Skill recording in progress (recording line in the box)
  hold?: boolean | null; // Waiting for an answer: the box is not hidden even after speech ends
};

export type State = {
  pack?: string;
  role?: string;
  awaiting?: "taste" | "deploy-confirm" | "mail-read" | "send-confirm" | "todo-confirm";
  tastes?: memory.Taste[];
  notes: { card: string; note: string }[];
  todoId?: string;
  done?: string[]; // ids of items finished in today's briefing
  setup?: boolean; // During "set up my workspace": picking music also goes on to open the Command Center
  todoAsked?: boolean;
  todoDraft?: { title: string; note?: string; steps?: string[]; role: string; area: string; pack: string }; // To-do awaiting confirmation before going on the board // a to-do was already created in this conversation (its number appears only after the background write finishes)
};

export type Effects = {
  /** Opens a tab. With background, the window is not brought to the front (playing music while hidden). Otherwise it is shown on the stage screen. */
  openUrl(url: string, match?: (u: string) => boolean, opts?: { background?: boolean; volume?: number }): Promise<void>;
  /** Selects the Command Center tab and brings the hidden browser to the front, filling the stage screen. */
  focusCommandCenter(): Promise<void>;
  /** Places the two windows half and half. "browser" is the automation Chrome (the window with the Command Center). No AI call. */
  layout(left: string, right: string): Promise<void>;
  /** Cues up music in advance (paused at 0 seconds at the start). So that it also starts right away in a hidden tab, plays it once on screen before clearing the stage. */
  cueMusic(url: string, volume: number): Promise<void>;
  /** Multiplies the volume of the playing YouTube player by a ratio (0.8 = 20% lower). Returns the new volume. */
  scaleMusicVolume(factor: number): Promise<number>;
  /** Clear the stage: hides the browser window (so its face shows only when needed). */
  clearStage(): Promise<void>;
  /** Email: open thread · write reply · send (sent replies are written down in the rehearsal ledger) */
  mailOpen(thread: string): Promise<void>;
  mailDraft(text: string): Promise<void>;
  mailSend(thread: string, reply: string): Promise<void>;
  addTask(task: { title: string; area: string; next?: string; priority?: string; status?: string; owner?: string }): Promise<string | null>;
  appendTask(id: string, note: string): Promise<void>;
  deploy(target: "local" | "prod", onStep?: (steps: Step[]) => void): Promise<string>;
};

export type Ctx = {
  say(text: string): void;
  ui(patch: UiPatch): void;
  show(view: string, data: unknown): void;
  memory: typeof memory;
  effects: Effects;
  state: State;
  log(text: string): void;
  /** For things that need not make the answer wait, like keeping records (pass records, to-dos): speak first, then do them in order in the background. */
  later(job: () => Promise<unknown>): void;
  /** Shows the tool Aide is currently using as one line in the box (icon + text, running → done). Names are in src/icons.ts. */
  act<T>(icon: string, text: string, work: () => Promise<T>, doneText?: string, pace?: string): Promise<T>;
};

export type SkillCode = {
  when?: (s: State) => boolean;
  /** For matching in code what patterns cannot decide (e.g. a taste name stored in memory). Returns the intent name if it matches. */
  accepts?: (s: State, text: string) => string | null;
  run(ctx: Ctx, intent: string, text: string): Promise<void>;
};

export type Skill = SkillCode & {
  name: string;
  description: string;
  priority: number;
  intents: { name: string; re: RegExp }[];
};

const SKILLS_DIR = resolve("skills");

/** Reads the SKILL.md front matter (--- ... ---). intents are lines of "name: regex". */
export function parseSkillMd(text: string): { name: string; description: string; priority: number; intents: { name: string; re: RegExp }[] } {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) throw new Error(L("SKILL.md에 머리말이 없어요", "SKILL.md has no header"));
  const out = { name: "", description: "", priority: 50, intents: [] as { name: string; re: RegExp }[] };
  let inIntents = false;
  for (const line of m[1].split("\n")) {
    if (/^intents:\s*$/.test(line)) {
      inIntents = true;
      continue;
    }
    const ind = line.match(/^\s+([a-z][\w-]*):\s*(.+)$/);
    if (inIntents && ind) {
      out.intents.push({ name: ind[1], re: new RegExp(ind[2].trim(), "i") });
      continue;
    }
    inIntents = false;
    const kv = line.match(/^([a-z]+):\s*(.*)$/);
    if (!kv) continue;
    if (kv[1] === "name") out.name = kv[2].trim();
    if (kv[1] === "description") out.description = kv[2].trim();
    if (kv[1] === "priority") out.priority = Number(kv[2]) || 50;
  }
  return out;
}

export function loadSkills(code: Record<string, SkillCode>, dir = SKILLS_DIR): Skill[] {
  if (!existsSync(dir)) return [];
  const skills: Skill[] = [];
  for (const name of readdirSync(dir)) {
    const md = join(dir, name, "SKILL.md");
    if (!existsSync(md) || !code[name]) continue;
    skills.push({ ...parseSkillMd(readFileSync(md, "utf8")), ...code[name] });
  }
  return skills.sort((a, b) => a.priority - b.priority);
}

/** The matching skill and intent. Skills whose when(state) is false are skipped. */
export function match(skills: Skill[], state: State, text: string): { skill: Skill; intent: string } | null {
  const t = text.trim();
  const c = core(t); // Patterns apply to the utterance with filler words and end punctuation removed (real-use patterns cover the whole utterance ^…$: src/skills/utterance.ts)
  for (const skill of skills) {
    if (skill.when && !skill.when(state)) continue;
    for (const it of skill.intents) if (it.re.test(c)) return { skill, intent: it.name };
    const accepted = skill.accepts?.(state, t);
    if (accepted) return { skill, intent: accepted };
  }
  return null;
}

export const newState = (): State => ({ notes: [] });
