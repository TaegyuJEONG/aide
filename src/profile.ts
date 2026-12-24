// 지원자 프로필 (~/.aide/projects/jobsearch/shared/profile.json): Aide가 지원자에 대해 아는 것의 하나뿐인 원천.
//   지원 판단(Career Coach)·지원서(Application Writer)·앞단이 모두 같은 글을 통째로 읽는다. 새로 들은 말은 어느 역할에서
//   들었든 한 곳(정리 단계)을 거쳐 의미별 칸에 들어가고, 바뀐 값은 덧붙이지 않고 바꿔 쓴다.
//   읽고 쓰는 코드는 command-center/aide/applicant.py 하나다 (지원서 엔진 answer.py·fill.js도 같은 코드를 쓴다). 여기는 그 창구.
//   시험으로 정한 구조: command-center/aide/memeval/RESULTS.md
import { L } from "./lang.mjs";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as mem from "./aide-memory.js";
import { AIDE_ROOT, CC_AIDE_DIR, CC_DIR, FILL_DIR as FILL_DIR_FN } from "./install-root.js";

const SCRIPT = join(CC_AIDE_DIR(), "applicant.py");
const env = () => ({ ...process.env, AIDE_HOME: mem.AIDE_HOME() });
/** The applicant profile belongs to the job-search project, which is not part of the public Aide. Without its code every
 *  read here is empty and every write says so, with no process started and nothing in the log. */
const HERE = existsSync(SCRIPT);
const NOT_HERE = "no applicant profile in this Aide";

/** 칸을 기계적으로 채우는 코드(fill.js, greenhouse.ts)가 쓰는 모양. 프로필에서 매번 만들어 낸다 (저장하지 않는다). */
export type Legacy = {
  profile: Record<string, any>;
  facts: Record<string, any>;
  salary_policy: Record<string, any>;
  answers: Record<string, string>;
  education: any[];
  sources: Record<string, string>;
  experience_skills: Record<string, string>;
  switches: Record<string, string | null>; // fill.js 규칙이 읽는 Yes/No (프로필 값이 바뀌면 규칙은 물러나고 모델이 답한다)
};
/** 판단의 근거 후보: 프로필 항목(P…)과 이력서 조각(R…) */
export type Ground = { id: string; source: "profile" | "resume"; key: string; text: string; title?: string };
export type Filed = { durable?: boolean; filed?: boolean; summary?: string; changed?: string[]; procedure?: { text: string; role?: string | null } | null; error?: string | null; saved?: number };

const EMPTY: Legacy = { profile: {}, facts: {}, salary_policy: {}, answers: {}, education: [], sources: {}, experience_skills: {}, switches: {} };

function call(args: string[], input?: unknown, timeout = 20_000): { ok: boolean; out: string; err: string } {
  if (!HERE) return { ok: false, out: "", err: NOT_HERE };
  const r = spawnSync("python3", [SCRIPT, ...args], { input: input === undefined ? undefined : JSON.stringify(input), encoding: "utf8", timeout, env: env(), maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? "", err: String(r.stderr || r.error || "").trim().slice(-300) };
}
function json<T>(args: string[], input: unknown, fallback: T): T {
  const r = call(args, input);
  if (!r.ok) {
    if (HERE) console.log(`  (지원자 프로필 ${args[0]} 실패: ${r.err})`);
    return fallback;
  }
  try { return JSON.parse(r.out) as T; } catch { return fallback; }
}

export const legacy = (): Legacy => ({ ...EMPTY, ...json<Partial<Legacy>>(["legacy"], undefined, {}) });

/** 모든 역할이 읽는 글. judge=true면 연락처·설문 칸을 뺀다 (지원할지 판단하는 근거가 아니다). */
export function memory(judge = false): string {
  const r = call(judge ? ["memory", "--judge"] : ["memory"]);
  return r.ok ? r.out.trim() : "";
}

/** "이거 지원할까?"에 보낼 글과, 대답이 번호로 가리킬 근거 목록. 프로필을 못 읽으면 null. */
export function judgePrompt(posting: string, ask: string, lang: string, resume?: string): { prompt: string; items: Ground[] } | null {
  const r = json<{ prompt?: string; items?: Ground[] } | null>(["judge-prompt"], { posting, ask, lang, resume }, null);
  return r?.prompt ? { prompt: r.prompt, items: r.items ?? [] } : null;
}

/** '지원할까?' 스킬이 읽는 것: 판단에 쓰는 기억 일부 + 이력서 + 공고 본문 (측정: command-center/aide/judgeeval/RESULTS.md, 2026-11-26) */
export function judgeInput(tab: string, ask: string, lang: string): string | null {
  return json<{ prompt?: string } | null>(["judge-input"], { posting: tab, ask, lang }, null)?.prompt ?? null;
}

/** '지원할까?' 빠른 길 (2026-11-27): 코드가 먼저 본다 (커맨드 센터의 지원 이력, 못 하는 언어). say면 모델 없이 그 말로 끝,
 *  아니면 system+prompt로 모델을 한 번 부른다. not_posting이면 메인 세션으로 돌려보낸다. */
export type JudgeFast = { not_posting?: boolean; why?: string; say?: string; verdict?: string; lead?: string | null; system?: string; prompt?: string; checks?: any };
export function judgeFast(tab: string, ask: string, lang: string): JudgeFast | null {
  return json<JudgeFast | null>(["judge-fast"], { posting: tab, ask, lang }, null);
}

/** "지원하자" (2026-11-27): 커맨드 센터에서 이미 보낸 공고인지 보고, 아니면 전용 크롬에서 미리 채우기를 시작한다.
 *  start=false: 확인만 하고 아무것도 시작하지 않는다 (2026-12-02: 사용자 크롬에서 채울 때는 확인만 여기서 한다). */
export type ApplyFast = { not_posting?: boolean; why?: string; say?: string; verdict?: string; started?: boolean; url?: string; title?: string };
export function applyFast(tab: string, note = "", start = true): ApplyFast | null {
  return json<ApplyFast | null>(["apply-fast"], { posting: tab, note, dry: !start || process.env.VS_APPLY_DRY === "1" }, null); // dry: nothing starts
}

/** 스킬이 무엇을 읽고 어떤 말에 바로 넘어가는지 (applicant.py SKILL_MEMORY): 시작할 때 한 번 읽는다. */
let skillMem: Record<string, { triggers?: string[]; yes?: string }> | null = null;
const rx = (p: string) => { try { return [new RegExp(p, "i")]; } catch { return []; } };
export function skillTriggers(skill: string): RegExp[] {
  if (!skillMem) skillMem = json<Record<string, any>>(["skill-memory"], undefined, {});
  return (skillMem?.[skill]?.triggers ?? []).flatMap(rx);
}

/** 사용자가 한 항목을 직접 고친다 (에이드 상자의 판단 근거, 커맨드 센터). 빈 글이면 지운다. */
export function setPath(path: string, text: string): boolean {
  return json<{ ok?: boolean }>(["set", path, text], undefined, {}).ok === true;
}

/** 지원서에서 알게 된 연락처 (이름 등): 비어 있는 칸만 채운다. */
export function mergeIdentity(fields: Record<string, string | undefined>) {
  json(["identity"], fields, {});
}

// ── 쓰기: 한 번에 하나씩 뒤에서 (정리 단계는 모델을 한 번 불러 몇 초 걸린다)
let inflight: Promise<unknown> = Promise.resolve();
let before: Promise<unknown> = Promise.resolve(); // 정리 앞에서 아직 확인 중인 것 (memory-gate.ts)
export const until = (p: Promise<unknown>) => { before = Promise.all([before, p.catch(() => {})]); };
/** 정리 중인 말이 다 들어갈 때까지 기다린다: 방금 한 말을 판단·지원서가 놓치지 않게. */
export const settled = (): Promise<unknown> => before.then(() => inflight.catch(() => {}));

function runAsync(args: string[], input: unknown, timeout = 900_000): Promise<Filed> {
  if (!HERE) return Promise.resolve({ error: NOT_HERE });
  return new Promise((resolve) => {
    const p = spawn("python3", [SCRIPT, ...args], { env: env(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill(), timeout);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(timer); resolve({ error: String(e.message) }); });
    p.on("close", (code) => {
      clearTimeout(timer);
      try { resolve(code === 0 ? (JSON.parse(out) as Filed) : { error: err.trim().slice(-300) || `exit ${code}` }); } catch { resolve({ error: L("정리 결과를 읽지 못했어요", "Could not read the sorted result") }); }
    });
    p.stdin.end(JSON.stringify(input));
  });
}
function queue(args: string[], input: unknown): Promise<Filed> {
  const job = inflight.then(() => runAsync(args, input));
  inflight = job.catch(() => {});
  return job;
}

// 아래 쓰기(remember, fileAnswers)는 memory-gate.ts만 부른다: 기억은 적기 전에 Opus를 거친다.
/** 사용자가 한 말을 프로필에 정리한다. error가 있고 filed가 없으면 정리 단계가 돌지 못한 것: 부른 쪽이 다른 곳에 남겨야 한다. */
export const remember = (text: string): Promise<Filed> => queue(["remember"], { text });

/** 지원서의 빈 칸에 사용자가 준 답: 같은 질문에 다시 쓰도록 바로 저장만 한다 (모델 없음). */
export function saveAnswers(answers: Record<string, string>) {
  call(["answered"], { answers, file: false });
}
/** 그 답이 알려 주는 사실을 프로필에 정리한다 */
export const fileAnswers = (answers: Record<string, string>): Promise<Filed> => queue(["answered"], { answers });
