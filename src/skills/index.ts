// 스킬 묶음: SKILL.md(skills/) + 실행 코드(src/skills/)를 이어 붙이고, 한 대화 동안의 상태를 들고 있는다.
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
  // 뒤에서 하는 일은 한 줄로 세워 순서를 지킨다 (예: 할 일을 만든 뒤에야 같은 할 일에 덧붙일 수 있다)
  let queue: Promise<unknown> = Promise.resolve();
  const later = (job: () => Promise<unknown>) => {
    queue = queue.then(job).catch((e) => io.log(`  (뒤에서 하던 일 실패: ${e?.message ?? e})`));
  };
  // 이번 말에서 에이드가 쓴 도구들 (상자 아래 아이콘 줄). 새 말이 오면 비운다.
  let steps: Step[] = [];
  const act = async <T>(name: string, text: string, work: () => Promise<T>, doneText?: string, pace?: string): Promise<T> => {
    const i = steps.length;
    steps.push({ icon: icon(name), text, state: "run" });
    io.ui({ steps: [...steps] });
    const t0 = Date.now();
    try {
      const r = await work();
      // 연출 속도(pace.json): 너무 빨리 끝나면 미리 해 둔 것처럼 보인다. 최소 시간만큼은 도는 중으로 둔다.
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
    /** 뒤에서 하던 일이 다 끝날 때까지 기다린다 (점검기용) */
    settle: () => queue,
    /** 맞는 스킬 "이름:intent" (실행하지 않음). 없으면 null. */
    match(text: string): string | null {
      const m = match(skills, state, text);
      return m ? `${m.skill.name}:${m.intent}` : null;
    },
    /** 이름으로 바로 실행한다 (v2 앞단이 고른 스킬). 그 이름의 스킬이 없으면 null. */
    async run(name: string, text: string): Promise<string | null> {
      const sk = skills.find((x) => x.name === name);
      if (!sk) return null;
      steps = [];
      const intent = sk.intents[0]?.name ?? "run";
      await sk.run(ctx(), intent, text);
      return `${sk.name}:${intent}`;
    },
    /** 맞는 스킬이 있으면 실행하고 "이름:intent"를, 없으면 null(→ 원래 흐름)을 돌려준다. */
    async handle(text: string): Promise<string | null> {
      const m = match(skills, state, text);
      if (!m) return null;
      steps = [];
      await m.skill.run(ctx(), m.intent, text);
      return `${m.skill.name}:${m.intent}`;
    },
  };
}
