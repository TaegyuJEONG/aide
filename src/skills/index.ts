// Skill bundle: joins SKILL.md (skills/) + execution code (src/skills/), and holds the state for one conversation.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as memory from "../aide-memory.js";
import { confirm, deploy, music, start, today } from "./basics.js";
import { loadSkills, match, newState, type Ctx, type Effects, type SkillCode, type UiPatch } from "./engine.js";
import { emailReply } from "./email.js";
import { record } from "./record.js";
import { newCardSkill } from "../first-job-skill.js";
import { replaySkill } from "./replay.js";
import { icon } from "../icons.js";
import type { Step } from "./engine.js";

export const CODE: Record<string, SkillCode> = {
  start,
  music,
  today,
  deploy,
  confirm,
  "email-reply": emailReply,
  record,
  replay: replaySkill,
};

/** Which skill folder Aide loads (D100, 2026-12-12). Always the safe set (skills-real: music, start, open Command Center,
 *  record, replay; every pattern is the whole sentence, D55), in any mode and language. The old film set (skills/: deploy,
 *  confirm, email-reply) fired on one word anywhere ("deploy", "yes", "send"), so it is off: its
 *  code stays and it loads only with AIDE_DEMO_SKILLS=1. On 12/12 talking about "deploy" ran the deploy skill twice. */
export const DEMO_SKILLS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");
export const SAFE_SKILLS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills-real");
export const skillsDir = () => (process.env.AIDE_DEMO_SKILLS === "1" ? DEMO_SKILLS_DIR : SAFE_SKILLS_DIR);

export type SkillIO = {
  say(text: string): void;
  ui(patch: UiPatch): void;
  show(view: string, data: unknown): void;
  effects: Effects;
  log(text: string): void;
};

export function createSkills(io: SkillIO, dir?: string) {
  // the user's own "New idea" skills (first-job-skill.ts) load whatever the skill folder holds, also when there is none
  const cards = { name: "new-card", description: "Adds a card to one of the user's tabs", priority: 5, intents: [], ...newCardSkill };
  const skills = [...loadSkills(CODE, dir), cards].sort((a, b) => a.priority - b.priority);
  let state = newState();
  // Background work is lined up in a single queue to keep its order (e.g. you can only add to a to-do after it has been created)
  let queue: Promise<unknown> = Promise.resolve();
  const later = (job: () => Promise<unknown>) => {
    queue = queue.then(job).catch((e) => io.log(`  (Background job failed: ${e?.message ?? e})`));
  };
  // Tools Aide used for this utterance (the icon row under the box). Cleared when a new utterance arrives.
  let steps: Step[] = [];
  const act = async <T>(name: string, text: string, work: () => Promise<T>, doneText?: string, pace?: string): Promise<T> => {
    const i = steps.length;
    steps.push({ icon: icon(name), text, state: "run" });
    io.ui({ steps: [...steps] });
    const t0 = Date.now();
    try {
      const r = await work();
      // Staging pace (pace.json): if it finishes too fast, it looks as if it was done in advance. It is kept as running for at least the minimum time.
      const left = memory.pace(pace) - (Date.now() - t0);
      if (left > 0) await new Promise((res) => setTimeout(res, left));
      steps[i] = { ...steps[i], text: doneText ?? text, state: "done" };
      return r;
    } catch (e) {
      steps[i] = { ...steps[i], state: "fail" };
      throw e;
    } finally {
      io.ui({ steps: [...steps] });
    }
  };
  const ctx = (): Ctx => ({ ...io, memory, state, later, act });
  return {
    skills,
    get state() {
      return state;
    },
    reset() {
      state = newState();
    },
    /** Waits until all background work is finished (for the checker) */
    settle: () => queue,
    /** The matching skill as "name:intent" (does not run it). null if none. */
    match(text: string): string | null {
      const m = match(skills, state, text);
      return m ? `${m.skill.name}:${m.intent}` : null;
    },
    /** Runs directly by name (a skill picked by the v2 front stage). null if there is no skill with that name. */
    async run(name: string, text: string): Promise<string | null> {
      const sk = skills.find((x) => x.name === name);
      if (!sk) return null;
      steps = [];
      const intent = sk.intents[0]?.name ?? "run";
      await sk.run(ctx(), intent, text);
      return `${sk.name}:${intent}`;
    },
    /** If a skill matches, runs it and returns "name:intent"; otherwise returns null (→ original flow). */
    async handle(text: string): Promise<string | null> {
      const m = match(skills, state, text);
      if (!m) return null;
      steps = [];
      await m.skill.run(ctx(), m.intent, text);
      return `${m.skill.name}:${m.intent}`;
    },
  };
}
