// Aide 설정: 보관 개수 같은 오래 두고 바꾸는 값. config/settings.json에 저장한다.
// 대시보드 설정 탭에서 바꾸면 바로 반영된다 (다시 시작할 필요 없음).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const FILE = resolve("config/settings.json");

export const DEFAULTS = {
  keepRecordings: 10, // 내 목소리 녹음
  keepScreenshots: 20, // 화면 캡처
  keepHistory: 100, // 대화 기록 (텍스트)
  showHistory: 0, // 1: 상자의 도구 줄을 늘 보인다. 0(기본): 모델 이름 옆 "히스토리"를 눌러야 보인다 (2026-12-07)
  repeatCut: 0, // 1: 사용자가 말을 시작해 끊긴 역할의 말을 대답 뒤에 이어 읽는다. 0(기본): 끊은 말은 다시 읽지 않는다 (src/cut-speech.ts, 2026-12-07)
  journalDays: 7, // 새 세션이 읽는 일지 기간 (일). Command Center → 에이드 → 설정에서 바꾼다 (2026-12-04)
  applyBackground: 0, // 옛 길 (src/prefill.ts, 2026-12-01이 마지막): 1이면 "지원하자"가 그 길로 간다. 0(기본): 작성 역할과 손 (src/v2/ab.ts)
  applyInUserChrome: 0, // 0(기본): 작성 역할이 에이드 전용 크롬의 뒤 탭에서 채운다 (2026-12-07). 1: 예전처럼 사용자 크롬의 뒤 탭에서 (되돌리기)
};
export type Settings = typeof DEFAULTS;

// 각 항목이 저장되는 곳 (설정 화면에 보여준다)
const HOME = process.env.HOME ?? "";
export const PATHS = {
  keepRecordings: resolve(HOME, "Library/Caches/aide"),
  keepScreenshots: resolve("data/shots"),
  keepHistory: resolve("data/history.jsonl"),
};

const LIMITS: Record<keyof Settings, [number, number]> = {
  keepRecordings: [1, 1000],
  keepScreenshots: [1, 1000],
  keepHistory: [10, 5000],
  showHistory: [0, 1],
  repeatCut: [0, 1],
  applyBackground: [0, 1],
  applyInUserChrome: [0, 1],
  journalDays: [1, 30],
};

// 모드: demo = 촬영용 서랍(~/.aide-demo, 영어, 외부 화면, 연출 파일), real = 매일 쓰는 서랍(~/.aide, 한국어, 연출 없음).
// config/settings.json의 "mode"(또는 VS_MODE)로 고르고, 모드별 기본값 위에 파일 값이 덮인다.
// 파일에 mode가 없으면 예전 그대로(파일 값만) 동작한다.
export type Mode = "demo" | "real";
export const PROFILES: Record<Mode, Record<string, unknown>> = {
  demo: { aideHome: "~/.aide-demo", locale: "en-US", screen: "external" },
  real: { aideHome: "~/.aide", locale: "en-US", screen: "cursor" },
};

let current: Settings = load();

function load(): Settings {
  let file: Record<string, any> = {};
  try {
    file = JSON.parse(readFileSync(FILE, "utf8"));
  } catch {}
  // 시험(scripts/test-*)은 사용자가 고른 언어를 따르지 않는다: 기대 글이 한국어다
  if (/\/scripts\/test-/.test(process.argv[1] ?? "")) delete file.locale;
  const mode = (process.env.VS_MODE ?? file.mode) as Mode | undefined;
  const profile = mode && PROFILES[mode] ? PROFILES[mode] : {};
  const own = mode && file.profiles?.[mode] ? file.profiles[mode] : {};
  return { ...DEFAULTS, ...file, ...profile, ...own, ...(mode ? { mode } : {}) } as Settings;
}

export const settings = () => current;
export const mode = (): Mode => ((current as any).mode === "real" ? "real" : "demo");
export const isReal = () => mode() === "real";

/** 값을 검사해서 저장한다. 잘못된 값은 범위 안으로 맞춘다. */
export function updateSettings(patch: Partial<Record<keyof Settings, unknown>>): Settings {
  const next = { ...current };
  for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    if (patch[k] === undefined) continue;
    const n = Math.round(Number(patch[k]));
    if (!Number.isFinite(n)) continue;
    const [lo, hi] = LIMITS[k];
    next[k] = Math.min(hi, Math.max(lo, n));
  }
  let file: Record<string, any> = {};
  try {
    file = JSON.parse(readFileSync(FILE, "utf8"));
  } catch {}
  for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) file[k] = next[k];
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(file, null, 2) + "\n");
  current = load();
  return current;
}

export const settingsFileExists = () => existsSync(FILE);

// 일하는 모드 (2026-12-05): Aide 메인에만, 셋. 사용자가 Command Center → 에이드 → 설정에서 고르고, 고른 값은 계속 간다.
// trust = 맡김 (짧은 말도 바로 하고 한 뒤 말함, 되돌릴 수 없는 일만 물음), normal = 보통 (기본), plan = 계획 (바꾸기·채우기·
// 역할 맡기기 전에 계획을 말하고 '네'를 기다림). 메일 보내기와 결제는 어느 모드에서도 막힌다 (cc/main.ts permit, 프롬프트).
// "mode"(demo/real)와는 다른 값이라 이름이 workMode. Command Center가 Aide가 꺼져 있어도 파일에 바로 쓰므로, 읽을 때마다 파일에서 읽는다.
export const WORK_MODES = ["trust", "normal", "plan"] as const;
export type WorkMode = (typeof WORK_MODES)[number];
export function workMode(): WorkMode {
  try {
    const m = JSON.parse(readFileSync(FILE, "utf8")).workMode;
    if ((WORK_MODES as readonly string[]).includes(m)) return m;
  } catch {}
  return "normal";
}

// 화면이 바뀐 일 보고 (2026-12-09, 이유: 선호가 다를 수 있으니 설정에 둔다): 셋. 커맨드 센터 → 에이드 → 설정.
// ask = 물어보기 (기본: 둘러보기가 있으면 "둘러보기가 준비됐어요 …"만 먼저 묻고 고른 쪽으로), show = 바로 둘러보기 (대본이
// 있으면 묻지 않고 튼다), tell = 말로만 (둘러보기를 내놓지 않고 보고를 읽는다). 켜고 끄기가 아니라 셋인 까닭: 매번 묻는 것이
// 귀찮은 사람(바로 보기)과 화면을 안 보는 사람(말로만)이 다르다. workMode처럼 커맨드 센터가 파일에 바로 쓰니 읽을 때마다 읽는다.
export const TOUR_REPORTS = ["ask", "show", "tell"] as const;
export type TourReport = (typeof TOUR_REPORTS)[number];
export function tourReport(): TourReport {
  try {
    const m = JSON.parse(readFileSync(FILE, "utf8")).tourReport;
    if ((TOUR_REPORTS as readonly string[]).includes(m)) return m;
  } catch {}
  return "ask";
}
