// Restarting Aide without losing work (2026-12-07; rule: fixed code, not a remembered habit).
//
// What went wrong once: the main put "sleep 30; pkill …; launchctl kickstart -k …" in the background. Its own short
// line was said, then the Opus report it had queued (~25 s of speech) started and was cut 22 s in by the kill; its
// question never reached the user, and the Designer had to be stopped by hand before it.
//
// Now one path, in code, for every restart the main asks for (mcp__aide__restart; the stop guard turns the main's own launchctl /
// pkill / build-app.sh away to it, src/cc/stopguard.mjs):
//   0. Only after the user said so (2026-12-10, src/restart-ok.ts): their order, their yes to "다시 켤까요?", or a box button
//      that says it. Otherwise nothing is turned off and the main is told to ask.
//   1. Look first (unsafe): what a restart would lose for good is found from what can be seen, not from what a model thinks:
//      shells put in the background (a resumed session does not get them back) and roles in the middle of a tool that changes
//      something (a form field, an upload, a file write, a command). Shells: told to the user before anything stops, and the
//      restart waits for "그래도 다시 켜" (force). A role's background shell is not one of them since 2026-12-09: the stop guard
//      runs it outside the role's session (src/cc/detach.mjs), it lives through the restart, and last.json lists its folder.
//   2. Build Aide.app when asked (helper/build-app.sh), while the roles keep working.
//   3. Box only (kind "box"): when the speech is over, only the box process ends; coworker starts the new one (launchHelper).
//      The main session and its roles are not touched.
//   4. Aide (kind "aide"): drain. A file (drain.json) tells the stop guard to turn down every role's next tool call with "write
//      what you did and what is left, then end". The tool a role is in finishes. Up to DRAIN_MS for every role to end. A role
//      still in a changing tool then: the restart is called off and the user is told (never cut in the middle of a change).
//      Roles that ended this way are written down as cut by the restart (cc/main.ts), with their own words of what is left.
//   5. Wait for quiet (not an "off": nothing is turned off yet): the main's turn over, nothing being said or held to be said, the user not talking, for QUIET_STABLE_MS (at most
//      QUIET_MAX_MS; never while the user talks). The inbox and the resume question wait meanwhile (paused).
//   6. Save & stop: a marker (last.json) says it was planned, and a detached shell runs launchctl kickstart -k. At the next start the
//      cut roles are picked up by themselves (src/resume.ts, planned: no loop guard, no count cap).
// Not covered: a restart from outside (a terminal, launchd after a crash, a reboot). Those are found at the next start as before.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";
import { PASSED as PASS } from "./cc/prompts.js";
import { saveTabs } from "./restart-tabs.js";
import { goAhead, useGoAhead } from "./restart-ok.js";
import { drainText, expected, Progress, type RestartView } from "./restart-view.js";
// @ts-ignore: plain .mjs shared with the hooks
import { changing as changes, READ_ONLY } from "./cc/changing.mjs";
// @ts-ignore: plain .mjs shared with the hooks
import { progress as stepsOf } from "./cc/steps.mjs";
// @ts-ignore: plain .mjs shared with the hooks
import { stepEstimate } from "./cc/durations.mjs";
import { L } from "./lang.mjs";

export const DRAIN_MS = 60_000;
/** quiet this long before going off: the box counts it down (D59; 1.5 s before, too short to count) */
export const QUIET_STABLE_MS = 3_000;
export const QUIET_MAX_MS = 120_000;
/** after the user stops talking: this much longer before anything is turned off (2026-12-12, D102) */
export const SPEECH_PAUSE_MS = 1_500;
/** launchd label of the Aide service; an installed copy gets its own from the installer (AIDE_LABEL, docs/spec/16-install.md) */
export const LABEL = process.env.AIDE_LABEL ?? "tech.talktoaide.aide.coworker";

export const DIR = (home = AIDE_HOME()) => join(home, "work", "restart");
/** the stop guard reads this: while it is here and its coworker lives, every role's next tool call is turned down */
export const DRAIN_FILE = (home?: string) => join(DIR(home), "drain.json");
/** written at start: this coworker takes restarts through mcp__aide__restart (the stop guard sends the main's own ones here) */
export const API_FILE = (home?: string) => join(DIR(home), "api.json");
/** the last planned restart: read at the next start (resume picks the cut roles up without the loop guard) */
export const LAST_FILE = (home?: string) => join(DIR(home), "last.json");
/** the user's words said while a restart was on its way (D73): kept on disk, so they outlive the process */
export const SAID_FILE = (home?: string) => join(DIR(home), "said.json");
/** words kept longer than this are not acted on any more (the restart did not come back) */
export const SAID_MAX_MS = 10 * 60_000;
/** the process is still here this long after the kick: it did not take, the restart is given up */
export const OFF_MAX_MS = 60_000;

export function holdWords(text: string, home?: string, now = Date.now()) {
  let l: { at: number; text: string }[] = [];
  try { l = JSON.parse(readFileSync(SAID_FILE(home), "utf8")); } catch {}
  mkdirSync(DIR(home), { recursive: true });
  writeFileSync(SAID_FILE(home), JSON.stringify([...(Array.isArray(l) ? l : []), { at: now, text }]));
}
/** the kept words, in the order said, once ("" when none) */
export function takeWords(home?: string, now = Date.now()): string {
  const f = SAID_FILE(home);
  if (!existsSync(f)) return "";
  let l: { at: number; text: string }[] = [];
  try { l = JSON.parse(readFileSync(f, "utf8")); } catch {}
  rmSync(f, { force: true });
  return (Array.isArray(l) ? l : []).filter((x) => x?.text && now - x.at <= SAID_MAX_MS).map((x) => x.text).join("\n");
}

export { READ_ONLY };
/** What a role may lose without being asked to finish up: a step begun this short a time ago is done again from its start.
 *  A first value (the same minute as DRAIN_MS), to be measured against the step records (steps.mjs). */
export const STEP_CHEAP_MS = 60_000;

/** in the stop guard's answer to a draining role's tool call (cc/stopguard.mjs decideDrain): the drain reached that role */
export const DRAIN_SEEN = L("에이드가 곧 다시 켜져요", "Aide is about to restart");
/** the first words the stop guard tells a drained role to end on */
export const DRAIN_HEAD = /^\s*다시 켜기 전에 여기까지/;
/** A role marked for the drain ended: is that a cut by the restart (picked up at the next start, its report not read)?
 *  Only when the drain reached it: a tool turned down (hit), or its report opens the way the drain asks, or it did not
 *  complete. One that finished its own work while Aide drained is done like any other (2026-12-09 12:2x: a PM's whole
 *  report was written down as cut, never read, picked up after the restart, and the main declining it put it back in
 *  the box as "이어 하지 못함" again and again). */
export function cutByRestart(o: { drained?: boolean; userStop?: boolean; hit?: boolean; report?: string; status?: string }): boolean {
  if (!o.drained || o.userStop) return false;
  if (o.status !== "completed") return true;
  return !!o.hit || DRAIN_HEAD.test(o.report ?? "");
}

/** detached: a shell that runs outside the role's session (src/cc/detach.mjs): cutting the role does not cut it */
export type InFlight = { name: string; input?: any; since: number; detached?: boolean };
export type RoleNow = { id: string; who: string; goal?: string; inflight: InFlight[] };
/** detached: a role's background shell that runs outside its session (src/cc/detach.mjs, its job folder): a restart does not cut it */
export type ShellNow = { id: string; what: string; since: number; owner?: string; detached?: string };
export type Now = { roles: RoleNow[]; shells: ShellNow[]; mainBusy: boolean };
export type Unsafe = { who: string; what: string; why: string };

/** what the main session tells about itself (cc/main.ts Cc implements it) */
export interface Source {
  now(): Now;
  /** these roles are being drained: their end is written down as a cut by the restart, and their report is not read aloud */
  drain(ids: string[]): void;
  /** the restart was called off: roles drained so far are picked up again now */
  undrain(): void;
  /** the hands at work and the task each is on (src/restart-tabs.ts writes them down before the stop) */
  tabs?(): { hand: string; task?: string }[];
}

const cmdOf = (f: InFlight) => String(f.input?.command ?? f.input?.script ?? "").replace(/\s+/g, " ").trim();
const short = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** a tool in flight that a restart would cut in the middle of a change (anything but reading, cc/changing.mjs) */
export function changing(f: InFlight): boolean { return changes(f); }

/** where a role is in its steps (cc/steps.mjs): the current one (total + 1: all ended), how long ago it began, and how long
 *  a step usually takes by the record (0: no record) */
export type RoleStep = { n: number; total: number; elapsedMs: number; estMs: number };
export function roleStep(home: string, id: string, now = Date.now()): RoleStep | null {
  const p = stepsOf(home, id, now);
  return p ? { n: p.n, total: p.total, elapsedMs: p.elapsedMs, estMs: stepEstimate(home, p.role, p.total) } : null;
}
/** How a role is ended for a restart: "now" = what it would do again is little (its step just began, or all steps ended):
 *  cut without waiting; "step" = its step ends within STEP_CHEAP_MS by the record: let it, then turn it down; "drain" = turn
 *  its next tool down so that it writes what is left (as for a role with no steps) */
export function judge(s: RoleStep | null): "now" | "step" | "drain" {
  if (!s) return "drain";
  if (s.n > s.total || s.elapsedMs < STEP_CHEAP_MS) return "now";
  const left = s.estMs - s.elapsedMs;
  return left > 0 && left <= STEP_CHEAP_MS ? "step" : "drain";
}

/** Before anything stops: what a restart would lose for good, seen from the session's state. */
// A role's background shell runs outside its session since 2026-12-09 (src/cc/detach.mjs): it lives through the restart and its
// result stays in its job folder, read by the role continued after it. Only a shell that could not be moved out (the main's own,
// or one started by an older Aide) is a loss.
export function preflight(n: Now): Unsafe[] {
  return n.shells.filter((s) => !s.detached).map((s) => ({ who: s.owner ?? "Aide", what: short(s.what), why: L("뒤에서 도는 명령이라 다시 켜면 결과를 다시 못 받아요", "a command running in the background; a restart would lose its result") }));
}

/** At the end of the drain: roles still in the middle of a change. */
export function stillChanging(n: Now): Unsafe[] {
  const out: Unsafe[] = [];
  // a shell moved outside the role's session goes on without it: nothing is left half done
  for (const r of n.roles) for (const f of r.inflight) if (!f.detached && changing(f)) {
    const name = String(f.name).split("__").pop()!;
    out.push({ who: r.who, what: short(name === "Bash" ? cmdOf(f) : name), why: L("하던 변경이 아직 안 끝나서 끊으면 반쯤 바뀐 채로 남아요", "a change is not finished; stopping now would leave it half done") });
  }
  return out;
}

/** the sentence the user hears when a restart waits for them */
export function unsafeSentence(u: Unsafe[], stage: "before" | "drain"): string {
  const who = [...new Set(u.map((x) => x.who))].join(", ");
  const head = u.length === 1 ? `${who}의 '${u[0].what}'` : `${who}의 일 ${u.length}개`;
  const en = u.length === 1 ? `${who}'s "${u[0].what}"` : `${u.length} pieces of work by ${who}`;
  if (L("ko", "en") === "en") return stage === "before"
    ? `${en} ${u.length === 1 ? "is" : "are"} running in the background, so restarting now would lose the result. I have not turned off yet. Restart now anyway?`
    : `${en} ${u.length === 1 ? "is" : "are"} still changing something, so stopping now would leave it half done. I did not restart, and the roles go on. Restart now anyway?`;
  return stage === "before"
    ? `${head}가 뒤에서 돌고 있어서, 지금 다시 켜면 그 결과를 이어 받지 못해요. 아직 안 껐어요. 그래도 지금 다시 켤까요?`
    : `${head}가 아직 무언가를 바꾸는 중이라 끊으면 반쯤 바뀐 채로 남아요. 그래서 다시 켜지 않았고, 역할들은 그대로 이어 해요. 그래도 지금 다시 켤까요?`;
}

export type Request = { kind?: "aide" | "box"; build?: boolean; force?: boolean; why?: string };
/** what the button is told. asked: nothing is off, the user was asked this */
export type Pressed = { restarting: boolean; asked?: string };
export type Deps = {
  source: () => Source | null;
  /** speech playing or queued, or words held to be said */
  speaking: () => boolean;
  /** the user is talking (key down) or their words are being written down */
  userTalking: () => boolean;
  /** the inbox and the resume question wait while a restart is on its way */
  pause: (on: boolean) => void;
  say: (text: string) => void;
  log: (l: string) => void;
  /** helper/build-app.sh */
  build?: () => Promise<{ ok: boolean; out: string }>;
  /** ends the box process (not Aide.app --claude …): coworker starts the new one */
  killBox?: () => Promise<number>;
  /** before the stop: which tab each task is on and where its filled values were kept (src/restart-tabs.ts) */
  saveTabs?: () => Promise<unknown>;
  /** launchctl kickstart -k, from a process that outlives this one */
  kick?: () => void;
  home?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  drainMs?: number;
  quietMaxMs?: number;
  /** the steps shown in the box (src/restart-view.ts, D59): ui.json "restart" */
  view?: (v: RestartView | null) => void;
  ko?: () => boolean;
  /** where a role is in its steps (default: the step record under home) */
  step?: (id: string) => RoleStep | null;
  /** the user's go-ahead for this restart: why it counts, or "" (default: src/restart-ok.ts, used once) */
  goAhead?: () => string;
};

export class Restarter {
  /** a restart on its way: the step it is at */
  step: "" | "build" | "drain" | "quiet" | "save" | "off" = "";
  private kind: "aide" | "box" = "aide";
  private cancelled = false;
  /** what the box shows of this restart (none without d.view) */
  readonly progress: Progress | null;
  constructor(private d: Deps) {
    this.progress = d.view ? new Progress({ dir: () => DIR(this.home()), patch: d.view, now: () => this.now(), ko: d.ko }) : null;
  }

  private now() { return this.d.now ? this.d.now() : Date.now(); }
  private sleep(ms: number) { return this.d.sleep ? this.d.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms)); }
  private home() { return this.d.home ?? AIDE_HOME(); }

  /** this coworker takes restarts (the stop guard reads it to send the main's own restart commands here) */
  announce() {
    mkdirSync(DIR(this.home()), { recursive: true });
    try { rmSync(DRAIN_FILE(this.home()), { force: true }); } catch {} // a drain of the Aide before this one is over
    writeFileSync(API_FILE(this.home()), JSON.stringify({ pid: process.pid, at: new Date(this.now()).toISOString(), tool: "mcp__aide__restart" }));
  }

  /** The progress box's red button, or the spoken "멈춰", before the save: the restart is called off (roles drained so far are
   *  picked up again). During the build the build still ends (and installs), but nothing goes off: the box lets go at once */
  cancel(): boolean {
    if (!this.step || this.step === "save" || this.step === "off" || this.cancelled) return false;
    this.cancelled = true;
    if (this.step === "build") { this.progress?.clear(); this.d.pause(false); this.d.say(L("다시 켜기를 멈췄어요.", "I stopped the restart.")); }
    return true;
  }

  /** the user's new words wait (D73): an Aide restart is on its way and not called off */
  holding(): boolean { return !!this.step && this.kind === "aide" && !this.cancelled; }

  /**
   * Command Center's "다시 켜기" button (src/dashboard.ts /api/restart): the user's own press, so no go-ahead is looked for.
   * From there on it is the same restart as the main's. asked: it waits for the user (the question is also said aloud).
   */
  press(o: { force?: boolean } = {}): Pressed {
    if (this.step) return { restarting: this.kind === "aide" };
    const r = this.begin({ kind: "aide", force: o.force, why: L("커맨드 센터의 다시 켜기 버튼", "The Restart button in Command Center") });
    return { restarting: r.started, ...(r.asked ? { asked: r.asked } : {}) };
  }

  /**
   * The main's restart (mcp__aide__restart). Returns at once with what happens; the rest runs here, in code.
   * The returned text is for the main; what the user must hear is said by code.
   */
  request(r: Request): string {
    const kind = r.kind === "box" ? "box" : "aide";
    if (this.step) return `이미 다시 켜는 중이야 (${this.step}). 다시 부르지 마. "${PASS}"이라고만 답해.`;
    // only after the user said so (src/restart-ok.ts): a role's report or the main's own judgement is not a go-ahead
    const ok = this.d.goAhead ? this.d.goAhead() : goAhead(this.now());
    if (!ok) {
      this.d.log(`  (다시 켜기 보류: 사용자 승인 없음 · ${kind}${r.why ? ` · ${r.why}` : ""})`);
      const what = kind === "box" ? "상자를 다시 띄워야" : "에이드를 다시 켜야";
      return `안 껐어. 다시 켜기는 사용자가 좋다고 한 뒤에만 해. 사용자에게 "${what} 적용돼요. 지금 다시 켤까요?"처럼 한 문장으로 묻고 차례를 끝내 (마지막 문장이 다시 켤지 묻는 물음이어야 해). `
        + `사용자가 '네'라고 하거나 다시 켜라고 하면 그때 같은 값으로 다시 불러. 묻기 어려운 때(다른 물음이 답을 기다리는 중)면 묻지 말고 "${what} 적용돼요"라고만 알려.`;
    }
    if (!this.d.goAhead) useGoAhead();
    return this.begin(r).text;
  }

  /** the go-ahead is there: look for what would be lost, then run. text: for the main */
  private begin(r: Request): { started: boolean; text: string; asked?: string } {
    const kind = r.kind === "box" ? "box" : "aide";
    // launchd brings Aide back (scripts/tech.talktoaide.aide.coworker.plist sets VS_SUPERVISED=1); run by hand, nothing would
    if (kind === "aide" && !this.d.kick && process.env.VS_SUPERVISED !== "1") return { started: false, text: "이 에이드는 launchd 밖에서 돌고 있어서 끄면 다시 켜지지 않아. 사용자에게 그렇다고 한 문장으로 말해." };
    const src = this.d.source();
    const n = src?.now() ?? { roles: [], shells: [], mainBusy: false };
    if (kind === "aide" && !r.force) {
      const u = preflight(n);
      if (u.length) {
        this.d.log(`  (다시 켜기 보류: ${u.map((x) => `${x.who}·${x.what}`).join(", ")})`);
        const asked = unsafeSentence(u, "before");
        this.d.say(asked);
        return { started: false, asked, text: `안 껐어. 끊으면 이어 할 수 없는 일: ${u.map((x) => `${x.who} '${x.what}' (${x.why})`).join("; ")}. 에이드가 사용자에게 이미 물었어: 너는 덧붙이지 말고 "${PASS}"이라고만 답해. 사용자가 그래도 켜라고 하면 force: true로 다시 불러.` };
      }
    }
    this.cancelled = false;
    this.kind = kind;
    this.step = r.build ? "build" : kind === "box" ? "quiet" : "drain";
    this.progress?.begin(kind, !!r.build);
    void this.run(kind, r).catch((e) => { this.d.log(`  (다시 켜기 오류: ${e?.message ?? e})`); this.finish(false); });
    const roles = n.roles.map((x) => x.who);
    return { started: true, text: kind === "box"
      ? `${r.build ? "상자 앱을 빌드하고, " : ""}말이 끝나면 상자만 다시 띄워. 메인 세션과 역할은 그대로야. 한 문장으로만 알리고 끝내.`
      : `${r.build ? "상자 앱을 빌드한 뒤 " : ""}${roles.length ? `일하던 역할(${[...new Set(roles)].join(", ")})이 하던 도구만 마치고 한 일·남은 일을 남기면(최대 ${Math.round((this.d.drainMs ?? DRAIN_MS) / 1000)}초) ` : ""}말이 다 끝난 뒤 에이드를 다시 켜. 켜지면 끊긴 역할은 자동으로 이어 해. 사용자에게 한 문장으로만 알리고 차례를 끝내: 다른 도구를 부르지 마.` };
  }

  private async run(kind: "aide" | "box", r: Request) {
    if (r.build) {
      if (!this.d.build) throw new Error("build 없음");
      this.d.log("  (다시 켜기: 상자 앱 빌드)");
      this.progress?.step("build");
      const b = await this.d.build();
      if (this.cancelled) return this.callOff(false); // said when it was pressed
      if (!b.ok) { this.d.say(L("상자 앱 빌드가 실패해서 다시 켜지 않았어요.", "The box app did not build, so I did not restart.")); this.d.log(`  (빌드 실패: ${b.out.slice(-300)})`); return this.finish(false); }
    }
    if (kind === "box") {
      this.step = "quiet";
      if (!(await this.quiet(false))) return this.callOff();
      await this.afterSpeech();
      this.progress?.off(); // "상자 다시 띄우는 중": the new box's "ready" checks it (coworker → ready())
      const k = this.d.killBox ? await this.d.killBox() : 0;
      this.d.log(`  (다시 켜기: 상자만 ${k}개 끔, coworker가 새로 띄움)`);
      return this.finish(true);
    }
    // drain
    this.step = "drain";
    this.d.pause(true);
    const src = this.d.source();
    const first = src?.now().roles ?? [];
    // each role by what it would lose (cc/steps.mjs): "now" are cut without waiting, "step" work on until their step ends
    const how = new Map<string, "now" | "step" | "drain">(), wait: Record<string, number> = {};
    const weigh = (r: RoleNow) => {
      const st = this.d.step ? this.d.step(r.id) : roleStep(this.home(), r.id, this.now());
      const j = judge(st);
      how.set(r.id, j);
      if (j === "step") wait[r.id] = st!.n;
      if (st) this.d.log(`  (다시 켜기: ${r.who} ${Math.min(st.n, st.total)}/${st.total}단계 ${Math.round(st.elapsedMs / 1000)}초째 · ${j === "now" ? "바로 끊어도 잃는 게 적어요" : j === "step" ? "이 단계가 끝나면 끊어요" : "남은 일을 적고 끝내게 해요"})`);
    };
    const writeDrain = () => writeFileSync(DRAIN_FILE(this.home()), JSON.stringify({ pid: process.pid, at: new Date(this.now()).toISOString(), roles: first.map((x) => x.id), wait }));
    if (first.length) {
      mkdirSync(DIR(this.home()), { recursive: true });
      for (const r of first) weigh(r);
      writeDrain();
      src!.drain(first.map((x) => x.id));
      this.d.log(`  (다시 켜기: 역할 ${first.length}개 정리 기다림 · ${first.map((x) => x.who).join(", ")})`);
    }
    const until = this.now() + (this.d.drainMs ?? DRAIN_MS);
    const ko = this.d.ko ? this.d.ko() : true;
    const drainFrom = this.now();
    const took = first.length ? expected(DIR(this.home()), "drain") : undefined; // the bar goes toward the middle of the last five
    this.progress?.step("drain", first.length ? { text: drainText(0, first.length, ko), until, upTo: true, since: drainFrom, ...(took ? { est: drainFrom + Math.min(took, until - drainFrom) } : {}) } : {});
    while (this.now() < until && !this.cancelled) {
      const n = this.d.source()?.now();
      if (!n || !n.roles.length) break;
      // a role started meanwhile (the main handed something new) is drained too
      const fresh = n.roles.filter((x) => !first.some((y) => y.id === x.id));
      if (fresh.length) { first.push(...fresh); for (const r of fresh) weigh(r); writeDrain(); this.d.source()?.drain(fresh.map((x) => x.id)); }
      // only roles that lose little are left, none in the middle of a change: no reason to wait for their last words
      if (n.roles.every((r) => how.get(r.id) === "now" && !r.inflight.some((f) => !f.detached && changing(f)))) break;
      this.progress?.update({ text: drainText(first.length - n.roles.length, first.length, ko) });
      await this.sleep(500);
    }
    if (this.cancelled) return this.callOff();
    if (first.length) this.progress?.measure("drain", this.now() - drainFrom);
    const left = this.d.source()?.now() ?? { roles: [], shells: [], mainBusy: false };
    const u = [...stillChanging(left), ...(r.force ? [] : preflight(left))];
    if (u.length && !r.force) {
      this.d.log(`  (다시 켜기 그만둠: ${u.map((x) => `${x.who}·${x.what}`).join(", ")})`);
      this.callOff(false);
      this.d.say(unsafeSentence(u, "drain"));
      return;
    }
    if (left.roles.length) this.d.log(`  (다시 켜기: ${left.roles.length}개 역할은 바꾸는 중이 아니라 끊어요: ${left.roles.map((x) => x.who).join(", ")})`);
    if (first.length) this.progress?.update({ text: drainText(first.length, first.length, ko) });
    this.step = "quiet";
    if (!(await this.quiet(true))) return this.callOff();
    this.step = "save"; // no calling off from here on
    await this.afterSpeech(); // the user may have started to talk while the roles wound down
    this.progress?.step("save");
    mkdirSync(DIR(this.home()), { recursive: true });
    try { const rows = await (this.d.saveTabs ? this.d.saveTabs() : saveTabs({ home: this.home(), tasks: () => this.d.source()?.tabs?.() ?? [] })); this.d.log(`  (다시 켜기: 탭 ${(rows as any[])?.length ?? 0}개 위치를 적어 둠)`); }
    catch (e: any) { this.d.log(`  (다시 켜기: 탭 위치를 못 적음: ${e?.message ?? e})`); }
    writeFileSync(LAST_FILE(this.home()), JSON.stringify({ pid: process.pid, at: new Date(this.now()).toISOString(), why: r.why ?? "", forced: !!r.force, drained: first.map((x) => x.id),
      jobs: left.shells.filter((s) => s.detached).map((s) => ({ owner: s.owner, what: s.what, dir: s.detached })) }));
    try { rmSync(DRAIN_FILE(this.home()), { force: true }); } catch {}
    this.step = "off";
    await this.afterSpeech(); // saving the tabs took time: the last look, right before the stop
    this.progress?.off(); // the box stays on (keepBoxOnExit) and shows this until the new Aide checks it
    this.d.log("  (다시 켜기: 지금 끔)");
    (this.d.kick ?? kick)();
    setTimeout(() => { if (this.step === "off") { this.d.log("  (다시 켜기: 꺼지지 않아 그만둠)"); this.finish(false); } }, OFF_MAX_MS).unref?.();
  }

  /** nothing said or to be said, the main's turn over, the user not talking: for QUIET_STABLE_MS. Never while the user talks. */
  private async quiet(mainToo: boolean): Promise<boolean> {
    const max = this.now() + (this.d.quietMaxMs ?? QUIET_MAX_MS);
    let calm = 0;
    this.progress?.step("quiet");
    while (!this.cancelled) {
      const busy = this.d.speaking() || this.d.userTalking() || (mainToo && !!this.d.source()?.now().mainBusy);
      // the box counts the seconds left once it is quiet, and stops counting when someone talks again
      if (!busy) { if (!calm) { calm = this.now(); this.progress?.update({ until: calm + QUIET_STABLE_MS }); } if (this.now() - calm >= QUIET_STABLE_MS) return true; }
      else if (calm) { calm = 0; this.progress?.update({ until: null }); }
      if (this.now() > max && !this.d.userTalking()) return true; // the main or a voice stuck: go anyway, but not over the user
      await this.sleep(250);
    }
    return false;
  }

  /** Never turn anything off while the user talks (D102): wait until they have finished, plus SPEECH_PAUSE_MS. No time limit. */
  private async afterSpeech() {
    let still = 0;
    while (true) {
      if (this.d.userTalking()) still = 0;
      else if (!still) still = this.now();
      else if (this.now() - still >= SPEECH_PAUSE_MS) return;
      if (!still) this.d.log("  (다시 켜기: 사용자가 말하는 중이라 기다림)");
      await this.sleep(250);
    }
  }

  private callOff(say = true) {
    try { rmSync(DRAIN_FILE(this.home()), { force: true }); } catch {}
    this.d.source()?.undrain();
    if (say && this.cancelled) this.d.say(L("다시 켜기를 멈췄어요. 정리하던 역할은 이어서 해요.", "I stopped the restart. The roles that were wrapping up go on."));
    this.finish(false);
  }

  private finish(ok: boolean) {
    if (!ok) this.progress?.clear();
    this.d.pause(false);
    this.step = "";
    this.cancelled = false;
  }
}

// 실행 설정이 바뀐 다시 켜기 (2026-12-10): kickstart -k는 launchd에 등록된 설정을 다시 읽지 않는다. 저장소의 설정
// (scripts/tech.talktoaide.aide.coworker.plist)이 등록된 것(~/Library/LaunchAgents)과 내용이 다르면 그것을 옮겨 놓고 다시 등록한다
// (bootout → bootstrap). 새 설정이 틀렸거나 등록이 안 되면 옛 설정을 되돌려 등록하고, 그것도 안 되면 kickstart로 켠다:
// 에이드가 꺼진 채 남지 않게. 어느 길로 갔는지는 work/restart/kick.log에 남는다.
export const REPO_PLIST = resolve("scripts", `${LABEL}.plist`);
export const INSTALLED_PLIST = () => join(process.env.HOME ?? "", "Library", "LaunchAgents", `${LABEL}.plist`);
/** 두 plist의 내용(주석 빼고)이 다른가. 읽을 수 없으면 다르지 않다고 본다 (예전처럼 kickstart) */
export function plistChanged(repo = REPO_PLIST, installed = INSTALLED_PLIST(), plutil = "plutil"): boolean {
  const read = (p: string) => { try { return JSON.stringify(JSON.parse(execFileSync(plutil, ["-convert", "json", "-o", "-", p], { timeout: 5000 }).toString())); } catch { return null; } };
  if (!existsSync(repo) || !existsSync(installed)) return false;
  const a = read(repo), b = read(installed);
  return a !== null && b !== null && a !== b;
}
/** 다시 등록하는 셸 글: 새 설정을 검사하고, 옛 것을 남겨 두고, 등록이 안 되면 옛 것으로 되돌린다 */
export function reloadScript(uid: number, repo: string, installed: string, log: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const dom = `gui/${uid}`, job = `${dom}/${LABEL}`, bak = `${installed}.bak`;
  return [
    `say() { echo "$(date '+%H:%M:%S') $*" >> ${q(log)}; }`,
    `boot() { for i in 1 2 3 4 5; do launchctl bootstrap ${dom} ${q(installed)} 2>>${q(log)} && return 0; sleep 1; done; return 1; }`,
    `sleep 0.3`,
    `if ! plutil -lint -s ${q(repo)}; then say "새 실행 설정이 틀려서 예전처럼 kickstart"; launchctl kickstart -k ${job}; exit 0; fi`,
    `cp ${q(installed)} ${q(bak)} && cp ${q(repo)} ${q(installed)} || { say "실행 설정을 옮기지 못해 kickstart"; launchctl kickstart -k ${job}; exit 0; }`,
    `launchctl bootout ${job} 2>>${q(log)}`,
    `if boot; then say "새 실행 설정으로 다시 등록함"; exit 0; fi`,
    `say "새 실행 설정 등록 실패: 옛 설정으로 되돌림"`,
    `cp ${q(bak)} ${q(installed)}`,
    `if boot; then say "옛 실행 설정으로 다시 등록함"; exit 0; fi`,
    `say "옛 설정 등록도 실패: kickstart"; launchctl kickstart -k ${job}`,
  ].join("\n");
}

/** launchctl kickstart -k from a shell that is not in this process group: it outlives this coworker.
 *  실행 설정이 바뀌었으면 kickstart 대신 다시 등록한다 (위 reloadScript). */
export function kick() {
  const uid = process.getuid?.() ?? 501;
  const changed = plistChanged();
  if (changed) mkdirSync(DIR(), { recursive: true });
  const sh = changed
    ? reloadScript(uid, REPO_PLIST, INSTALLED_PLIST(), join(DIR(), "kick.log"))
    : `sleep 0.3; launchctl kickstart -k gui/${uid}/${LABEL}`;
  spawn("/bin/sh", ["-c", sh], { detached: true, stdio: "ignore" }).unref();
}

/** the box processes: Aide.app's binary with no --claude / --claude-pty (those run Claude Code sessions and stay) */
export function boxPids(ps: { pid: number; command: string }[]): number[] {
  return ps.filter((p) => /Aide\.app\/Contents\/MacOS\/Aide(\s|$)/.test(p.command) && !/\s--claude(-pty)?\b/.test(p.command)).map((p) => p.pid);
}

export function killBox(): Promise<number> {
  return new Promise((r) => execFile("ps", ["-axo", "pid=,command="], { maxBuffer: 16 * 1024 * 1024, timeout: 5000 }, (e, out) => {
    if (e) return r(0);
    const ps = String(out).split("\n").map((l) => /^\s*(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m![1], command: m![2] }));
    const pids = boxPids(ps);
    for (const p of pids) try { process.kill(p, "SIGTERM"); } catch {}
    r(pids.length);
  }));
}

/** helper/build-app.sh (swift build + install into ~/Applications) */
export function buildApp(repo = resolve(".")): Promise<{ ok: boolean; out: string }> {
  return new Promise((r) => execFile("/bin/sh", [join(repo, "helper", "build-app.sh")], { cwd: join(repo, "helper"), timeout: 600_000, maxBuffer: 32 * 1024 * 1024 },
    (e, out, err) => r({ ok: !e, out: String(out ?? "") + String(err ?? "") })));
}

/** The last planned restart, when this start follows it (resume: no loop guard, no count cap). Read once. */
export function plannedStart(home?: string, now = Date.now(), within = 10 * 60_000): { drained: string[] } | null {
  try {
    const f = LAST_FILE(home);
    if (!existsSync(f)) return null;
    const l = JSON.parse(readFileSync(f, "utf8"));
    if (l.pid === process.pid || l.seen || now - Date.parse(l.at) > within) return null;
    writeFileSync(f, JSON.stringify({ ...l, seen: new Date(now).toISOString() }));
    return { drained: Array.isArray(l.drained) ? l.drained : [] };
  } catch { return null; }
}

// ── module-level wiring: the main session (cc/main.ts) is made inside Brain; coworker owns the Restarter ──────────────────
let source: Source | null = null;
let restarter: Restarter | null = null;
export function setSource(s: Source) { source = s; }
export function getSource() { return source; }
export function setRestarter(r: Restarter) { restarter = r; }
/** cc/main.ts tool "restart" */
export function requestRestart(r: Request): string {
  if (!restarter) return "이 에이드는 다시 켜기를 받지 못해. 사용자에게 다시 켜기를 지금 할 수 없다고 한 문장으로 말해.";
  return restarter.request(r);
}
export function pressRestart(o: { force?: boolean } = {}): Pressed { return restarter?.press(o) ?? { restarting: false }; }
export function cancelRestart(): boolean { return restarter?.cancel() ?? false; }
/** A planned restart is going off now: the box app is left on (it shows "다시 켜는 중" until the new Aide takes it over). */
export function keepBoxOnExit(): boolean { return restarter?.step === "off" && !!restarter.progress?.view && restarter.progress.view.kind === "aide"; }
/** The roles ended for the last planned restart, read without marking it seen (plannedStart does that, for resume). */
export function lastDrained(home?: string, now = Date.now(), within = 10 * 60_000): string[] {
  try { const l = JSON.parse(readFileSync(LAST_FILE(home), "utf8")); return l.pid !== process.pid && now - Date.parse(l.at) <= within && Array.isArray(l.drained) ? l.drained : []; } catch { return []; }
}
export function restarting(): boolean { return !!restarter?.step; }
