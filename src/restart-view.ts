// What a restart is doing, shown in the box (D59, 2026-12-09, the user asked for this).
//
// The steps of src/restart.ts, in order (2026-12-09: the old "Turn off when the talking ends" did not turn anything off, and the save came
// after it by name; the names did not match what happened): Build the box app (when asked) → Wrap up roles (roles end what they are
// doing; N of M, at most 60 s) → Wait for quiet / "3 s once it is quiet" (nothing is turned off yet: the speech ends, then 3 s of quiet,
// counted down) → Save & stop (last.json, then the process goes) → Starting (the new process) → Back on
// (its box is up) → Resume N / "Hand over the cut-off work again" (N = the cut tasks really found at the start, not the roles asked to wrap
// up; checked when the main has taken them over, then it all goes; a task that already ended is not counted). Done steps are checked.
// A box-only restart is titled "Restarting the box" and has no wrap-up, no save and no resume.
//
// The box reads it from ui.json ("restart"), as everything else. The Aide that goes off cannot say what happens next, so the
// view is also kept on disk (work/restart/progress.json): the new Aide picks it up at once (boot), before its first ui.json
// write, so the box that stayed on (restart.ts keepBoxOnExit) goes on showing "Restarting" and then checks it.
// The time the slow steps take is measured each time (took.json = Starting; took-drain.json = Wrap up roles; took-resume.json = Resume):
// the box fills a bar toward the middle of the last five, and with none measured yet only moves a bar.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type StepKey = "build" | "drain" | "quiet" | "save" | "off" | "on" | "resume";
export type Step = { key: StepKey; text: string; state: "wait" | "now" | "done" };
export type RestartView = {
  kind: "aide" | "box";
  /** when the restart was asked for (epoch ms) */
  at: number;
  steps: Step[];
  /** the step now ends by this time (epoch ms): the box counts the seconds left */
  until?: number;
  /** "at most": it may end sooner (roles that end their work) */
  upTo?: boolean;
  /** the step now began at `since` and should end near `est`: the box fills a bar. Without est the bar only moves */
  since?: number;
  est?: number;
  /** Resume: the cut tasks found at the start (undefined until the new Aide has looked) */
  found?: number;
};

export const PROGRESS = (dir: string) => join(dir, "progress.json");
/** the measured times of one slow step: "off" (Starting, took.json), "drain" or "resume" */
export type Timed = "off" | "drain" | "resume";
export const TOOK = (dir: string, what: Timed = "off") => join(dir, what === "off" ? "took.json" : `took-${what}.json`);
/** the finished list stays this long */
export const SHOW_ON_MS = 6000;
/** Resume that the main never took over (no word from it): the list goes anyway after this */
export const RESUME_MAX_MS = 90_000;
/** a view on disk older than this is not picked up (the restart did not come back) */
export const BOOT_MAX_MS = 5 * 60_000;

const KO: Record<StepKey, string> = { build: "상자 앱 빌드", drain: "역할 마무리", quiet: "조용해지면 3초", save: "저장하고 끄기", off: "켜는 중", on: "켜졌어요", resume: "끊긴 일 이어 맡기기" };
const EN: Record<StepKey, string> = { build: "Build the box app", drain: "Wrap up roles", quiet: "Wait for quiet (3s)", save: "Save & stop", off: "Starting", on: "Back on", resume: "Resume cut tasks" };

export function drainText(done: number, all: number, ko = true): string {
  if (!all) return ko ? KO.drain : EN.drain;
  return ko ? `${KO.drain} · 역할 ${all}개 중 ${done}개 끝` : `${EN.drain} · ${done} of ${all} done`;
}
export function onText(kind: "aide" | "box", ko = true): string {
  if (kind === "box") return ko ? "상자를 다시 띄웠어요" : "The box is back";
  return ko ? KO.on : EN.on;
}
/** n: the cut tasks really found (undefined: not looked yet) */
export function resumeText(n: number | undefined, ko = true): string {
  if (!n) return ko ? KO.resume : EN.resume;
  return ko ? `끊긴 일 ${n}개 이어 맡기기` : `Resume ${n} ${n === 1 ? "task" : "tasks"}`;
}

/** the middle of the last five measured times of a step (ms), or undefined */
export function expected(dir: string, what: Timed = "off"): number | undefined {
  try {
    const l: number[] = JSON.parse(readFileSync(TOOK(dir, what), "utf8")).filter((x: any) => Number.isFinite(x) && x > 0).slice(-5);
    if (!l.length) return undefined;
    const s = [...l].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  } catch { return undefined; }
}
function measured(dir: string, ms: number, what: Timed = "off") {
  let l: number[] = [];
  try { l = JSON.parse(readFileSync(TOOK(dir, what), "utf8")); } catch {}
  try { mkdirSync(dir, { recursive: true }); writeFileSync(TOOK(dir, what), JSON.stringify([...(Array.isArray(l) ? l : []), Math.round(ms)].slice(-10))); } catch {}
}

/** The new Aide, before it writes ui.json: the restart it comes from, still at "Restarting". Not the Aide that wrote it. */
export function boot(dir: string, o: { pid?: number; now?: number } = {}): RestartView | null {
  try {
    const f = PROGRESS(dir);
    if (!existsSync(f)) return null;
    const j = JSON.parse(readFileSync(f, "utf8"));
    const now = o.now ?? Date.now();
    const off = j?.view?.steps?.find((s: Step) => s.key === "off");
    if (!j?.view || j.pid === (o.pid ?? process.pid) || off?.state !== "now" || now - Number(j.wrote) > BOOT_MAX_MS) { rmSync(f, { force: true }); return null; }
    return j.view as RestartView;
  } catch { return null; }
}

export class Progress {
  view: RestartView | null = null;
  private clearTimer: ReturnType<typeof setTimeout> | null = null;
  constructor(private o: {
    dir: () => string;
    patch: (v: RestartView | null) => void;
    now?: () => number;
    ko?: () => boolean;
    /** the timer for the finished list going away (tests pass their own) */
    later?: (fn: () => void, ms: number) => void;
    /** the timer that ends a Resume nobody answered (tests pass their own) */
    guard?: (fn: () => void, ms: number) => void;
  }) {}
  private guardTimer: ReturnType<typeof setTimeout> | null = null;

  private now() { return this.o.now ? this.o.now() : Date.now(); }
  private ko() { return this.o.ko ? this.o.ko() : true; }
  private label(k: StepKey) { return (this.ko() ? KO : EN)[k]; }

  /** a restart starts: every step it will go through, none done yet */
  begin(kind: "aide" | "box", build: boolean) {
    this.cancelClear();
    const keys: StepKey[] = [...(build ? ["build" as const] : []), ...(kind === "aide" ? ["drain", "quiet", "save", "off", "on", "resume"] as StepKey[] : ["quiet", "off", "on"] as StepKey[])];
    this.view = { kind, at: this.now(), steps: keys.map((key) => ({ key, text: key === "off" && kind === "box" ? (this.ko() ? "상자 다시 띄우는 중" : "Restarting the box") : this.label(key), state: "wait" })) };
    this.write();
  }

  /** this step now: the ones before it are done. o: its words and its clock */
  step(key: StepKey, o: { text?: string; until?: number; upTo?: boolean; since?: number; est?: number } = {}) {
    const v = this.view;
    if (!v) return;
    const at = v.steps.findIndex((s) => s.key === key);
    if (at < 0) return;
    v.steps = v.steps.map((s, i) => ({ ...s, state: i < at ? "done" : i === at ? "now" : "wait", ...(i === at && o.text ? { text: o.text } : {}) }));
    delete v.until; delete v.upTo; delete v.since; delete v.est;
    if (o.until !== undefined) v.until = o.until;
    if (o.upTo) v.upTo = true;
    if (o.since !== undefined) v.since = o.since;
    if (o.est !== undefined) v.est = o.est;
    this.write();
  }

  /** the step now: new words or a new clock (null clears it) */
  update(o: { text?: string; until?: number | null }) {
    const v = this.view;
    if (!v) return;
    const s = v.steps.find((x) => x.state === "now");
    let changed = false;
    if (s && o.text !== undefined && s.text !== o.text) { s.text = o.text; changed = true; }
    if (o.until !== undefined && (o.until ?? undefined) !== v.until) { if (o.until === null) delete v.until; else v.until = o.until; changed = true; }
    if (changed) this.write();
  }

  /** "Starting": the bar goes toward the time measured before */
  off() {
    const since = this.now();
    const took = this.view?.kind === "aide" ? expected(this.o.dir()) : undefined;
    this.step("off", { since, ...(took ? { est: since + took } : {}) });
  }

  /** "Wrap up roles" took this long (only when roles were wrapped up): kept for the next bar */
  measure(what: "drain", ms: number) { if (ms > 0) measured(this.o.dir(), ms, what); }

  /** The view a new Aide picked up at its start (boot). */
  adopt(v: RestartView) { this.view = v; this.o.patch(v); }

  /** The box is up again: "Back on" is checked. A restart of Aide goes on to "Hand over the cut-off work again" (resumeFound / resumeHanded
   *  tell it); a box-only restart is over. The time it took is kept for next time. */
  ready() {
    const v = this.view;
    if (!v) return;
    const off = v.steps.find((s) => s.key === "off");
    if (off?.state !== "now") return;
    if (v.kind === "aide" && v.since) measured(this.o.dir(), this.now() - v.since);
    const resume = v.steps.find((s) => s.key === "resume");
    v.steps = v.steps.map((s) => ({ ...s, state: s.key === "resume" ? "now" : "done", ...(s.key === "on" ? { text: onText(v.kind, this.ko()) } : {}) }));
    delete v.until; delete v.upTo; delete v.since; delete v.est;
    if (!resume) return this.finish();
    const since = this.now();
    const took = expected(this.o.dir(), "resume");
    v.since = since; if (took) v.est = since + took;
    this.write();
    try { rmSync(PROGRESS(this.o.dir()), { force: true }); } catch {} // the new Aide is the one that shows it now: nothing to hand on
    const guard = this.o.guard ?? ((fn, ms) => { this.guardTimer = setTimeout(fn, ms); this.guardTimer.unref?.(); });
    guard(() => this.resumeEnd(false), RESUME_MAX_MS);
  }

  /** The new Aide looked for the cut tasks: n of them are to be handed to the main (0: nothing cut, the step goes). */
  resumeFound(n: number) {
    const v = this.view;
    const r = v?.steps.find((s) => s.key === "resume");
    if (!v || r?.state !== "now" || v.found !== undefined) return;
    if (n <= 0) { v.steps = v.steps.filter((s) => s.key !== "resume"); delete v.since; delete v.est; return this.finish(); }
    v.found = n;
    r.text = resumeText(n, this.ko());
    this.write();
  }

  /** The main took the cut tasks over: "Hand over the cut-off work again" is checked, then the list goes. */
  resumeHanded() { this.resumeEnd(true); }

  private resumeEnd(real: boolean) {
    const v = this.view;
    const r = v?.steps.find((s) => s.key === "resume");
    if (!v || r?.state !== "now") return;
    if (real && v.found && v.since) measured(this.o.dir(), this.now() - v.since, "resume");
    r.state = "done";
    delete v.since; delete v.est;
    this.finish();
  }

  /** every step checked: shown a little longer, then gone */
  private finish() {
    const v = this.view;
    if (!v) return;
    v.steps = v.steps.map((s) => ({ ...s, state: "done" }));
    delete v.until; delete v.upTo; delete v.since; delete v.est;
    this.write();
    try { rmSync(PROGRESS(this.o.dir()), { force: true }); } catch {}
    if (this.guardTimer) { clearTimeout(this.guardTimer); this.guardTimer = null; }
    this.cancelClear();
    const later = this.o.later ?? ((fn, ms) => { this.clearTimer = setTimeout(fn, ms); });
    later(() => this.clear(), SHOW_ON_MS);
  }

  /** called off, failed, or over */
  clear() {
    this.cancelClear();
    if (this.guardTimer) { clearTimeout(this.guardTimer); this.guardTimer = null; }
    if (!this.view) return;
    this.view = null;
    try { rmSync(PROGRESS(this.o.dir()), { force: true }); } catch {}
    this.o.patch(null);
  }

  private cancelClear() { if (this.clearTimer) { clearTimeout(this.clearTimer); this.clearTimer = null; } }

  private write() {
    const v = this.view;
    if (!v) return;
    this.o.patch(JSON.parse(JSON.stringify(v)));
    try { mkdirSync(dirname(PROGRESS(this.o.dir())), { recursive: true }); writeFileSync(PROGRESS(this.o.dir()), JSON.stringify({ pid: process.pid, wrote: this.now(), view: v })); } catch {}
  }
}
