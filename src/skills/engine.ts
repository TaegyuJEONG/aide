// 스킬 엔진: 말을 스킬에 맞춰 보고, 맞으면 AI 없이 바로 실행한다 (아키텍처 9절 ③ "스킬 먼저").
// 스킬마다 두 조각:
//   skills/<이름>/SKILL.md   Agent Skills 형식(name, description) + 우리가 더한 intents(말 패턴), priority
//   src/skills/<이름>.ts      실행 코드: run(ctx, intent, text), 선택적으로 when(state)
// 맞는 스킬이 없으면 null → 원래 흐름(brain)으로 넘어간다.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import * as memory from "../aide-memory.js";
import { core } from "./utterance.js";
import { L } from "../lang.mjs";

export type List = { title?: string; items: string[]; selected?: number };
/** 상자(data/ui.json)에 더하는 값. null이면 지운다. */
export type Step = { text: string; state: "run" | "done" | "fail"; icon?: string }; // icon: src/icons.ts의 그림 주소
export type UiPatch = {
  pack?: string | null;
  role?: string | null;
  list?: List | null;
  receipt?: string | null;
  steps?: Step[] | null; // 상자에 보이는 작업 단계 (배포처럼 뒤에서 도는 일)
  rec?: { started: number; count: number; steps: { text: string; icon: string }[] } | null; // 스킬 녹화 중 (상자에 녹화 줄)
  hold?: boolean | null; // 대답을 기다리는 중: 말이 끝나도 상자를 숨기지 않는다
};

export type State = {
  pack?: string;
  role?: string;
  awaiting?: "taste" | "deploy-confirm" | "mail-read" | "send-confirm" | "todo-confirm";
  tastes?: memory.Taste[];
  notes: { card: string; note: string }[];
  todoId?: string;
  done?: string[]; // 오늘 브리핑에서 끝낸 항목 id
  setup?: boolean; // "작업 공간 준비" 중: 음악을 고르면 커맨드 센터까지 연다
  todoAsked?: boolean;
  todoDraft?: { title: string; note?: string; steps?: string[]; role: string; area: string; pack: string }; // 보드에 넣기 전 확인받는 할 일 // 이번 대화에서 할 일을 이미 만들었다 (번호는 뒤에서 기록이 끝나야 생김)
};

export type Effects = {
  /** 탭을 연다. background면 창을 앞으로 꺼내지 않는다 (숨긴 채 음악 틀기). 아니면 무대 화면에 보여 준다. */
  openUrl(url: string, match?: (u: string) => boolean, opts?: { background?: boolean; volume?: number }): Promise<void>;
  /** 커맨드 센터 탭을 고르고, 숨겨 둔 브라우저를 무대 화면에 꽉 채워 앞으로 꺼낸다. */
  focusCommandCenter(): Promise<void>;
  /** 두 창을 반반 배치한다. "browser"는 자동화 Chrome(커맨드 센터가 있는 창). AI 호출 없음. */
  layout(left: string, right: string): Promise<void>;
  /** 음악을 미리 걸어 둔다 (처음 0초에 멈춘 채). 숨긴 탭에서도 바로 나오게, 무대를 비우기 전에 한 번 화면에서 틀어 본다. */
  cueMusic(url: string, volume: number): Promise<void>;
  /** 재생 중인 유튜브 플레이어 볼륨에 비율을 곱한다(0.8 = 20% 낮춤). 새 볼륨을 돌려준다. */
  scaleMusicVolume(factor: number): Promise<number>;
  /** 무대 비우기: 브라우저 창을 숨긴다 (필요할 때만 얼굴이 나오게). */
  clearStage(): Promise<void>;
  /** 메일: 스레드 열기 · 답장 쓰기 · 보내기 (보낸 답장은 리허설 장부에 적는다) */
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
  /** 기록 남기기(통과 기록, 할 일)처럼 대답을 기다리게 할 필요 없는 일: 말을 먼저 하고, 뒤에서 순서대로 한다. */
  later(job: () => Promise<unknown>): void;
  /** 에이드가 지금 쓰는 도구를 상자에 한 줄로 보인다 (아이콘 + 글, 도는 중 → 끝). 이름은 src/icons.ts. */
  act<T>(icon: string, text: string, work: () => Promise<T>, doneText?: string, pace?: string): Promise<T>;
};

export type SkillCode = {
  when?: (s: State) => boolean;
  /** 패턴으로 못 정하는 말(예: 기억에 있는 취향 이름)을 코드로 맞출 때. 맞으면 intent 이름. */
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

/** SKILL.md 머리말(--- ... ---)을 읽는다. intents는 "이름: 정규식" 줄들. */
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

/** 맞는 스킬과 intent. when(state)가 false인 스킬은 건너뛴다. */
export function match(skills: Skill[], state: State, text: string): { skill: Skill; intent: string } | null {
  const t = text.trim();
  const c = core(t); // 패턴은 군말·끝 부호를 뗀 말에 (실사용 패턴은 말 전체 ^…$: src/skills/utterance.ts)
  for (const skill of skills) {
    if (skill.when && !skill.when(state)) continue;
    for (const it of skill.intents) if (it.re.test(c)) return { skill, intent: it.name };
    const accepted = skill.accepts?.(state, t);
    if (accepted) return { skill, intent: accepted };
  }
  return null;
}

export const newState = (): State => ({ notes: [] });
