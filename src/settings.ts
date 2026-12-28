// Aide settings: values that are kept for a long time and changed, such as retention counts. Saved in config/settings.json.
// Changes made in the dashboard's settings tab apply immediately (no restart needed).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const FILE = resolve("config/settings.json");

export const DEFAULTS = {
  keepRecordings: 10, // Recordings of my voice
  keepScreenshots: 20, // Screen captures
  keepHistory: 100, // Conversation log (text)
  showHistory: 0, // 1: always show the box's tool row. 0 (default): it shows only after pressing "히스토리" (History) next to the model name (2026-12-07)
  repeatCut: 0, // 1: a role's speech that was cut off because the user started talking is read on after the reply. 0 (default): cut-off speech is not read again (src/cut-speech.ts, 2026-12-07)
  journalDays: 7, // The journal period (days) a new session reads. Changed in Command Center → Aide → Settings (2026-12-04)
  applyBackground: 0, // Old path (src/prefill.ts, last on 2026-12-01): if 1, "let's apply" goes that way. 0 (default): the writing role and hands (src/v2/ab.ts)
  applyInUserChrome: 0, // 0 (default): the writing role fills in a background tab of Aide's dedicated Chrome (2026-12-07). 1: as before, in a background tab of the user's Chrome (revert)
};
export type Settings = typeof DEFAULTS;

// Where each item is saved (shown on the settings screen)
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

// Mode: demo = drawer for filming (~/.aide-demo, English, external display, staging files), real = drawer for daily use (~/.aide, Korean, no staging).
// Chosen with "mode" in config/settings.json (or VS_MODE), and the file's values are laid over the per-mode defaults.
// If the file has no mode, it works as before (file values only).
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
  // Tests (scripts/test-*) don't follow the language the user chose: the expected text is Korean
  if (/\/scripts\/test-/.test(process.argv[1] ?? "")) delete file.locale;
  const mode = (process.env.VS_MODE ?? file.mode) as Mode | undefined;
  const profile = mode && PROFILES[mode] ? PROFILES[mode] : {};
  const own = mode && file.profiles?.[mode] ? file.profiles[mode] : {};
  return { ...DEFAULTS, ...file, ...profile, ...own, ...(mode ? { mode } : {}) } as Settings;
}

export const settings = () => current;
export const mode = (): Mode => ((current as any).mode === "real" ? "real" : "demo");
export const isReal = () => mode() === "real";

/** Check the value and save it. A wrong value is brought within range. */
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

// Work mode (2026-12-05): only for the Aide main, three of them. The user picks in Command Center → Aide → Settings, and the chosen value carries on.
// trust = entrusted (does even brief requests right away and tells afterwards, asks only about irreversible things), normal = normal (default), plan = plan (before changing, filling, or
// handing work to a role, tells the plan and waits for '네' (yes)). Sending mail and payments are blocked in every mode (cc/main.ts permit, prompt).
// It is a different value from "mode" (demo/real), so the name is workMode. Command Center writes it straight to the file even when Aide is off, so it is read from the file every time.
export const WORK_MODES = ["trust", "normal", "plan"] as const;
export type WorkMode = (typeof WORK_MODES)[number];
export function workMode(): WorkMode {
  try {
    const m = JSON.parse(readFileSync(FILE, "utf8")).workMode;
    if ((WORK_MODES as readonly string[]).includes(m)) return m;
  } catch {}
  return "normal";
}

// Reporting work that changed the screen (2026-12-09, reason: preferences may differ, so it goes in settings): three options. Command Center → Aide → Settings.
// ask = ask (default: if there is a tour, first ask only "The tour is ready …" and go whichever way is chosen), show = tour right away (if there is a script,
// play it without asking), tell = words only (read the report without offering the tour). Why three rather than on/off: someone who finds being asked
// every time a nuisance (show right away) differs from someone who doesn't look at the screen (words only). Like workMode, the Command Center writes it straight to the file, so it is read every time.
export const TOUR_REPORTS = ["ask", "show", "tell"] as const;
export type TourReport = (typeof TOUR_REPORTS)[number];
export function tourReport(): TourReport {
  try {
    const m = JSON.parse(readFileSync(FILE, "utf8")).tourReport;
    if ((TOUR_REPORTS as readonly string[]).includes(m)) return m;
  } catch {}
  return "ask";
}
