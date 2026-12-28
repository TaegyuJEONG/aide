// Work cut off, asked about at the next start (2026-12-06, the user asked for this).
//
// Once per Aide start (the box app's first "ready"), at the entrance and nowhere else:
//  - roles: ~/.aide/tasks.jsonl, the last line of each task. "running" with no live Claude Code process holding its session
//    (this Aide's own children are not counted: they are new) is a cut: written down now as failed + cut "restart". A failed
//    line that cc/main.ts marked cut (usage limit, its process died under it) is one too. Answered ones are not asked again.
//  - work outside Aide: every ~/.aide/work/<name>/run-detached (a script that runs its job in its own process, so a restart
//    does not kill it). Its "status" says whether it is cut ("도중에 끊김" (cut off midway) / "interrupted"); "resume" goes on from there.
// Picked up by itself (2026-12-06, splitAuto): up to AUTO_MAX of what was found, newest first, go straight to the main (roles)
// or their own resume (jobs) once the floor is free, with one line in the box. Not: a role started over a day ago, a Writer
// whose form tab is gone, the same work twice, or anything during a restart loop. Those are asked about as below.
// Found: the box shows "N cut-off tasks · Coder·goal …" with "Continue · Drop", and once the floor is free Aide asks in one
// sentence ("… shall I continue?"). Each cut is asked about aloud once, ever (D38): at a later start it only shows in the box. Spoken "yes / continue" and "stop / no" are the same as the buttons (like src/inbox.ts).
// Continue: roles go to the main (cc/main.ts resumeCut: SendMessage in the same session, else the same role anew reading the
// cut role's record file); a detached job runs its own "resume". Drop: each is written down as answered, and not asked again.
// Shown while it is on its way (2026-12-08; it was unclear whether it had stopped or was still starting): from the
// moment the cut work is found until that role's box appears, the box says "Continuing · task name" (view.going). A line never
// stays for good: when the main's turn for it ends with no role started (GRACE_MS later), or nothing came in GOING_MS, it goes
// back to the cut list as "Couldn't continue" with the same two buttons, silently. Pressed "Continue" on that line and again no
// role came: the main read it and left it (already done), so it leaves the box, written down as dropped (2026-12-09).
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";
import * as taskLog from "./tasks.js";
import * as floor from "./floor.js";
import { bus } from "./events.js";
import { L } from "./lang.mjs";

/** the marker on this question (the inbox does not ask over it, and it does not ask over the inbox's) */
export const RESUME_BY = "aide:resume";

export type CutItem =
  | { kind: "role"; task: taskLog.Task }
  | { kind: "job"; name: string; file: string; key: string; status: string };
export type ResumeView = { count: number; items: { who: string; goal: string; why: string }[]; asked: boolean; later: boolean;
  /** being picked up now, until each role's box appears */
  going?: { who: string; goal: string }[];
  /** everything in items is work that could not be picked up just now */
  failed?: boolean } | null;
/** handed to the main and no role box by then: shown as not picked up (a start that comes later still clears it) */
export const GOING_MS = 90_000;
/** after the main's turn for it ends: a role's start event that is still on its way */
export const GRACE_MS = 5_000;

/** age: seconds since it started (ps etime) */
type Proc = { pid: number; ppid: number; command: string; age?: number };

/** ps etime ("[[dd-]hh:]mm:ss") in seconds */
export function etime(s: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(s.trim());
  return m ? (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+m[3]) * 60 + (+m[4]) : undefined;
}

/** every process now, as ps prints it (pid, parent, age, command line) */
export function processes(): Promise<Proc[]> {
  return new Promise((r) => execFile("ps", ["-axo", "pid=,ppid=,etime=,command="], { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }, (e, out) => {
    if (e) return r([]);
    r(String(out).split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m![1], ppid: +m![2], age: etime(m![3]), command: m![4] })));
  }));
}

// Why "running" roles were not found after a restart (2026-12-07: four roles cut, the log said "no cut-off work"): the old
// test took any process whose command line held the session id and the word "claude". A role's session id is the main's, and
// every Bash a Claude Code session runs carries its scratchpad path (/private/tmp/claude-501/<project>/<session>/scratchpad) in
// its command line, in its own process group, so a role's shell outlives the launchd kill of Aide's group; and the main Aide
// starts after the scan, through Aide.app, is not this Aide's child. Now: only Claude Code itself, holding the session by
// --resume / --session-id, started before this Aide and not under it. A role records the Aide that ran it (task.aide): that
// decides first (see findCut).
const CLAUDE_EXE = /((^|\/)(claude|\d+\.\d+\.\d+)|claude-code\/cli\.m?js)$/; // claude, ~/.local/share/claude/versions/2.1.337, npm's cli.js
/** a Claude Code process holds this session (--resume <id> / --session-id <id>), not one this Aide started itself */
export function sessionAlive(procs: Proc[], session: string, self = process.pid, selfAge = process.uptime()): boolean {
  if (!session) return false;
  const holds = new RegExp(`(^|\\s)--(resume|session-id)[ =]${session.replace(/[^A-Za-z0-9-]/g, "")}(\\s|$)`);
  const parent = new Map(procs.map((p) => [p.pid, p.ppid]));
  const mine = (pid: number) => { for (let p = pid, n = 0; p > 1 && n < 64; p = parent.get(p) ?? 0, n++) if (p === self) return true; return false; };
  return procs.some((p) => {
    const exe = p.command.split(/\s-/)[0].trim(); // the program, before its first flag
    return p.pid !== self && CLAUDE_EXE.test(exe) && holds.test(p.command) && !mine(p.pid) && !(p.age !== undefined && p.age < selfAge);
  });
}

/** the Aide that ran a role is still running (a role lives inside that Aide's main: when that Aide is gone, so is the role) */
export function aideAlive(procs: Proc[], pid: number | undefined, self = process.pid): boolean | undefined {
  if (!pid) return undefined;
  if (pid === self) return true;
  return procs.some((p) => p.pid === pid && /coworker/.test(p.command));
}

const JOB_CUT = /도중에\s*끊김|interrupted/i;

/** the detached jobs under AIDE_HOME/work and what their "status" says */
export async function jobs(home = AIDE_HOME(), timeoutMs = 20_000): Promise<{ name: string; file: string; status: string }[]> {
  const dir = join(home, "work");
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return []; }
  const out: { name: string; file: string; status: string }[] = [];
  for (const name of names) {
    const file = join(dir, name, "run-detached");
    try { if (!statSync(file).isFile()) continue; } catch { continue; }
    const status = await new Promise<string>((r) => execFile(file, ["status"], { timeout: timeoutMs, cwd: join(dir, name) }, (e, o, er) => r(String(o ?? "") + (e && !o ? String(er ?? e.message) : ""))));
    out.push({ name, file, status });
  }
  return out;
}

/** answers about detached jobs (they have no tasks.jsonl line): name → the status line of the cut that was answered */
const ANSWERED = (home = AIDE_HOME()) => join(home, "work", "resume-answered.json");
function answeredJobs(home?: string): Record<string, string> { try { return JSON.parse(readFileSync(ANSWERED(home), "utf8")); } catch { return {}; } }
function answerJob(name: string, key: string, home?: string) {
  const a = answeredJobs(home); a[name] = key;
  mkdirSync(join(home ?? AIDE_HOME(), "work"), { recursive: true });
  writeFileSync(ANSWERED(home), JSON.stringify(a, null, 2));
}
/** the cuts already asked about aloud (D38): not asked again at a later start */
const ASKED = (home = AIDE_HOME()) => join(home, "work", "resume-asked.json");
function askedCuts(home?: string): string[] { try { const l = JSON.parse(readFileSync(ASKED(home), "utf8")); return Array.isArray(l) ? l : []; } catch { return []; } }
function markAsked(keys: string[], home?: string) {
  mkdirSync(join(home ?? AIDE_HOME(), "work"), { recursive: true });
  writeFileSync(ASKED(home), JSON.stringify([...askedCuts(home), ...keys].slice(-200)));
}
const cutKey = (i: CutItem) => i.kind === "role" ? `role:${i.task.id}@${i.task.at}` : `job:${i.name}:${i.key}`;
/** which cut a status reports: the line that says why it stopped (and when), so a later cut is asked about again */
const jobKey = (status: string) => (status.split("\n").find((l) => /중단\s*이유|reason/i.test(l)) ?? status.split("\n").find((l) => JOB_CUT.test(l)) ?? "").trim();

/** Everything cut off before this start. Roles "running" with no live process are written down as cut now. */
export async function findCut(o: { procs?: Proc[]; jobs?: { name: string; file: string; status: string }[]; self?: number; selfAge?: number; home?: string } = {}): Promise<CutItem[]> {
  const procs = o.procs ?? await processes();
  const items: CutItem[] = [];
  for (const t of taskLog.latest()) {
    if (t.answered) continue;
    if (t.runner) continue; // a QA run by code (cc/qa-run.mjs): its boot starts it again, nobody is asked
    if (t.status === "running") {
      // the Aide that ran it decides when it is known (this Aide: at work; another still running: at work; gone: cut);
      // an older line without it: a Claude Code process still holding its session (a terminal's claude --resume)
      const byAide = aideAlive(procs, t.aide, o.self);
      if (byAide ?? sessionAlive(procs, t.session ?? t.id, o.self, o.selfAge)) continue;
      const cut: taskLog.Task = { ...t, status: "failed", cut: "restart", summary: t.summary || L("에이드가 다시 켜지며 끊겼어요.", "Cut off when Aide restarted.") };
      try { taskLog.record(cut); } catch {}
      items.push({ kind: "role", task: cut });
    } else if (t.status === "failed" && t.cut) items.push({ kind: "role", task: t });
  }
  const answered = answeredJobs(o.home);
  for (const j of o.jobs ?? await jobs(o.home)) {
    if (!JOB_CUT.test(j.status)) continue;
    const key = jobKey(j.status);
    if (answered[j.name] === key) continue;
    items.push({ kind: "job", name: j.name, file: j.file, key, status: j.status });
  }
  return items;
}


// Picked up without asking (2026-12-06, the user asked for this). At most AUTO_MAX at once; a role started more than AUTO_AGE_MS ago, one whose hand is gone (autoOk), and
// everything once Aide has picked work up AUTO_LOOP_N times in AUTO_LOOP_MS (a restart loop) are asked about as before.
export const AUTO_MAX = 3;
export const AUTO_AGE_MS = 24 * 3600_000;
export const AUTO_LOOP_N = 3, AUTO_LOOP_MS = 30 * 60_000;
const AUTO_LOG = (home = AIDE_HOME()) => join(home, "work", "auto-resume.json");
function autoStamps(home?: string): number[] { try { const l = JSON.parse(readFileSync(AUTO_LOG(home), "utf8")); return Array.isArray(l) ? l.filter((x) => typeof x === "number") : []; } catch { return []; } }
function autoStamp(home?: string, now = Date.now()) {
  const l = [...autoStamps(home).filter((t) => now - t < 24 * 3600_000), now];
  mkdirSync(join(home ?? AIDE_HOME(), "work"), { recursive: true });
  writeFileSync(AUTO_LOG(home), JSON.stringify(l));
}
/** the same work twice in the list (continued once, cut again under a new id): the latest only is picked up */
const sameWork = (i: CutItem) => i.kind === "role" ? `role:${i.task.pack ?? ""}:${i.task.role}:${i.task.goal}` : `job:${i.name}`;

/** Which cut items Aide picks up by itself now, and which are asked about. Duplicates (same work) are folded into the latest. */
// planned (2026-12-07, src/restart.ts): this start follows a restart the main asked for, after the roles wrote down what is left.
// Not a crash loop and not stale work: every cut role is picked up (no loop guard, no AUTO_MAX); the day limit and autoOk stay.
export function splitAuto(items: CutItem[], o: { autoOk?: (i: CutItem) => boolean; now?: number; home?: string; on?: boolean; planned?: boolean } = {}): { auto: CutItem[]; ask: CutItem[]; folded: CutItem[]; why?: string } {
  const now = o.now ?? Date.now();
  const latest = new Map<string, CutItem>();
  for (const i of items) latest.set(sameWork(i), i); // items come oldest first
  const folded = items.filter((i) => latest.get(sameWork(i)) !== i);
  const uniq = items.filter((i) => latest.get(sameWork(i)) === i);
  if (o.on === false) return { auto: [], ask: uniq, folded, why: "off" };
  const recent = autoStamps(o.home).filter((t) => now - t < AUTO_LOOP_MS);
  if (recent.length >= AUTO_LOOP_N && !o.planned) return { auto: [], ask: uniq, folded, why: "loop" };
  const max = o.planned ? Infinity : AUTO_MAX;
  const auto: CutItem[] = [], ask: CutItem[] = [];
  for (const i of [...uniq].reverse()) { // newest first get the places
    const t = i.kind === "role" ? Date.parse(i.task.at) : now;
    const ok = auto.length < max && (!Number.isFinite(t) || now - t <= AUTO_AGE_MS) && (o.autoOk ? o.autoOk(i) : true);
    (ok ? auto : ask).unshift(i);
  }
  return { auto, ask, folded };
}

export class Resume {
  items: CutItem[] = [];
  asked = false;
  later = false;
  private scanned = false;
  /** being picked up: due = when it counts as not picked up (set once it is handed to the main); again = it had already
   *  not been picked up once and the user pressed "Continue" anyway */
  private going: { item: CutItem; due?: number; again?: boolean }[] = [];
  /** until when the main's turn that continues handed-on roles may still be running (it says its line at the end) */
  private handingUntil = 0;
  /** cutKey of what could not be picked up */
  private failed = new Set<string>();

  constructor(private d: {
    floorBusy: () => boolean;
    speak: (text: string, by: string) => void;
    patch: (v: ResumeView) => void;
    /** continue: roles to the main (cc/main.ts resumeCut); how: "button" or the user's words */
    continueRoles: (tasks: taskLog.Task[], how: string) => void;
    /** a detached job's own resume (default: run-detached resume, in its own process) */
    continueJob?: (file: string) => void;
    find?: () => Promise<CutItem[]>;
    ko?: () => boolean;
    log?: (l: string) => void;
    home?: string;
    /** picked up without asking (default on); false: every cut is asked about as before */
    auto?: () => boolean;
    /** may this one be picked up without asking (cc/main.ts canAutoResume: a Writer only on its own live tab) */
    autoOk?: (i: CutItem) => boolean;
    /** this start follows a planned restart (src/restart.ts plannedStart): read once, at the scan */
    planned?: () => boolean;
    /** one line in Aide's box: what was picked up by itself */
    note?: (text: string, details: string[]) => void;
    now?: () => number;
  }) {
    // its question is a question like any other (src/floor.ts): a bare yes picks the work up, a bare no drops it; the main
    // does the same with its `question` tool for other words ("later", "continue the cut-off work" with nothing asked)
    floor.own("resume", (a, q, how) => {
      const only: CutItem[] | undefined = q.data?.items; // a yes or no is about what the question named
      if (!this.items.length) { if (a !== "yes" && a !== "now") return false; void this.lookAgain(how); return L("끊긴 일을 다시 찾아 이어서 해.", "Looking for the cut-off work again to continue it."); }
      if (a === "yes" || a === "now") { this.go(how, only); return L("끊긴 일을 이어서 맡겼어.", "The cut-off work goes on."); }
      if (a === "later") { this.snooze(); return L("상자에 남겨 뒀어.", "It stays in the box."); }
      this.drop(only); return L("끊긴 일을 그만두기로 적었어.", "The cut-off work is dropped.");
    });
    // the role's box appears with this event (coworker.ts); the main's turn for the resume ends with the other (cc/main.ts)
    bus.on("event", (e: any) => { if (e?.type === "role" && e.task) this.roleStarted(e); });
    bus.on("resume_turn", (ids: string[]) => this.turnDone(ids));
  }

  private now() { return this.d.now?.() ?? Date.now(); }

  /** A role started or went on: its "Continuing" line (or its "Couldn't continue", if it came late) is over. The same id when
   *  SendMessage continued it; a role started anew has a new id, so the same project and role handed to the main counts. */
  roleStarted(e: { task: string; role?: string; pack?: string }) {
    const same = (i: CutItem) => i.kind === "role" && i.task.id === e.task;
    const like = (i: CutItem) => i.kind === "role" && i.task.role === (e.role ?? "Aide") && (i.task.pack ?? "") === (e.pack ?? "");
    const g = this.going.find((x) => same(x.item)) ?? this.going.find((x) => x.due !== undefined && like(x.item));
    if (g) { this.going = this.going.filter((x) => x !== g); this.show(); return; }
    const lost = this.items.filter((i) => this.failed.has(cutKey(i)));
    const late = lost.find(same) ?? lost.find(like);
    if (!late || late.kind !== "role") return;
    this.items = this.items.filter((i) => i !== late);
    this.failed.delete(cutKey(late));
    // a role continued under its own id has its own fresh line already; the old cut of one started anew is answered
    if (late.task.id !== e.task) try { taskLog.record({ ...late.task, answered: "continued" }); } catch {}
    this.show();
  }

  /** The main's turn that was to continue these roles is over: what has not started now will not (after a short grace). */
  turnDone(ids: string[]) {
    const by = this.now() + GRACE_MS;
    for (const g of this.going) if (g.due !== undefined && g.item.kind === "role" && ids.includes(g.item.task.id)) g.due = Math.min(g.due, by);
    this.handingUntil = Math.min(this.handingUntil, by); // its closing line is being said by then (floorBusy takes over)
  }

  /** Not picked up: back in the cut list with its two buttons, written down as cut again, and not asked about aloud.
   *  The second time in a row (it was "Couldn't continue" and the user pressed "Continue" again): the main read it and left it,
   *  so it leaves the box, written down as dropped (2026-12-09: a finished PM's line came back after every press). */
  private notPickedUp(l: CutItem[]) {
    if (!l.length) return;
    const again = l.filter((i) => this.going.some((g) => g.item === i && g.again));
    this.going = this.going.filter((g) => !l.includes(g.item));
    if (again.length) {
      for (const i of again) {
        this.failed.delete(cutKey(i));
        if (i.kind === "role") try { taskLog.record({ ...i.task, answered: "dropped", auto: undefined, summary: `${i.task.summary ?? ""}${i.task.summary ? "\n" : ""}${L("(이어서 하기를 다시 눌렀지만 메인이 맡기지 않아 끊긴 일 목록에서 뺐어요)", "(Picked up twice but never started again, so it left the list of cut-off work)")}` }); } catch {}
        else answerJob(i.name, i.key, this.d.home);
      }
      this.items = this.items.filter((i) => !again.includes(i));
      this.d.log?.(`  (could not resume the second time either, so removed from the list: ${again.map((i) => this.who(i) + "·" + this.goal(i)).join(", ")})`);
      l = l.filter((i) => !again.includes(i));
      if (!l.length) { this.show(); return; }
    }
    for (const i of l) {
      this.failed.add(cutKey(i));
      if (i.kind === "role") try { taskLog.record({ ...i.task, answered: undefined, auto: undefined }); } catch {}
      else answerJob(i.name, "", this.d.home);
    }
    markAsked(l.map(cutKey), this.d.home);
    this.items = [...this.items.filter((i) => !l.includes(i)), ...l];
    this.later = false;
    this.d.log?.(`  (could not resume: ${l.map((i) => this.who(i) + "·" + this.goal(i)).join(", ")})`);
    this.show();
  }

  /** Hand these on: roles to the main (their lines stay until each box appears), jobs to their own resume. */
  private handOn(l: CutItem[], how: string, again: CutItem[] = []) {
    const roles = l.filter((i): i is Extract<CutItem, { kind: "role" }> => i.kind === "role");
    const broke: CutItem[] = [];
    for (const j of l) if (j.kind === "job") {
      answerJob(j.name, j.key, this.d.home);
      try { (this.d.continueJob ?? runResume)(j.file); this.d.log?.(`  (separately running job resumed ${how === "auto" ? "automatically " : ""}: ${j.name})`); }
      catch (e: any) { this.d.log?.(`  (${j.name} failed to resume: ${e?.message ?? e})`); broke.push(j); }
    }
    const due = this.now() + GOING_MS;
    this.going = [...this.going.filter((g) => !l.includes(g.item)), ...roles.map((item) => ({ item, due, ...(again.includes(item) ? { again: true } : {}) }))];
    this.show();
    this.notPickedUp(broke);
    if (!roles.length) return;
    this.handingUntil = due;
    try { this.d.continueRoles(roles.map((i) => i.task), how); }
    catch (e: any) { this.handingUntil = 0; this.d.log?.(`  (failed to hand the work on again: ${e?.message ?? e})`); this.notPickedUp(roles); }
  }

  /** found at the start and to be picked up without asking, once the floor is free (tick) */
  autoItems: CutItem[] = [];

  private ko() { return this.d.ko ? this.d.ko() : true; }

  /** Once per start: look for cut work, show it, and let tick() ask. */
  async scan(): Promise<CutItem[]> {
    if (this.scanned) return this.items;
    this.scanned = true;
    const found = await (this.d.find ?? (() => findCut({ home: this.d.home })))().catch((e) => { this.d.log?.(`  (failed to look for cut-off work: ${e?.message ?? e})`); return [] as CutItem[]; });
    const s = splitAuto(found, { autoOk: this.d.autoOk, home: this.d.home, now: this.d.now?.(), on: this.d.auto ? this.d.auto() : true, planned: this.d.planned?.() ?? false });
    // the same work cut twice: the older one is answered with the newer (never started twice)
    for (const i of s.folded) {
      if (i.kind === "role") try { taskLog.record({ ...i.task, answered: "continued", summary: `${i.task.summary ?? ""}${i.task.summary ? "\n" : ""}${L("(같은 일의 더 최근 끊김과 함께 다뤄요)", "(Handled together with a newer cut of the same work)")}` }); } catch {}
      else answerJob(i.name, i.key, this.d.home);
    }
    this.items = s.ask; this.autoItems = s.auto;
    this.going = s.auto.map((item) => ({ item })); // shown at once, also while someone still has the floor
    this.d.log?.(found.length ? `  (cut-off work: ${found.length}: ${found.map((i) => this.who(i) + "·" + this.goal(i)).join(", ")} · auto ${s.auto.length} · ask ${s.ask.length}${s.folded.length ? ` · duplicates ${s.folded.length}` : ""}${s.why === "loop" ? " · restarted several times in a short span, so auto-resume is stopped" : ""})` : "  (no cut-off work)");
    this.show();
    return found;
  }

  /** Pick up what was found to be picked up without asking: written down as continued first (never twice), then handed on. */
  private runAuto() {
    const l = this.autoItems; this.autoItems = [];
    if (!l.length) return;
    autoStamp(this.d.home, this.d.now?.());
    for (const i of l) if (i.kind === "role") try { taskLog.record({ ...i.task, answered: "continued", auto: true }); } catch {}
    const ko = this.ko();
    const names = [...new Set(l.map((i) => this.who(i)))].join(", ");
    this.d.note?.(ko ? `끊긴 일 ${l.length}개 자동으로 이어서 함 · ${names}` : `Picked up ${l.length} cut-off ${l.length > 1 ? "pieces" : "piece"} of work · ${names}`,
      l.map((i) => `${this.who(i)} · ${this.goal(i).slice(0, 80)} · ${this.why(i)}`));
    this.d.log?.(`  (cut-off work resumed automatically: ${l.map((i) => this.who(i) + "·" + this.goal(i)).join(", ")})`);
    this.handOn(l, "auto");
  }

  tick() {
    this.notPickedUp(this.going.filter((g) => g.due !== undefined && this.now() >= g.due).map((g) => g.item));
    if (this.autoItems.length && !this.d.floorBusy()) this.runAuto();
    if (this.autoItems.length) return; // what is picked up by itself goes first; questions wait
    // ...and until it is handed on: the main's turn that continues it runs outside the user's turns (floorBusy does not
    // see it) and ends with a line said aloud. 2026-12-10: the question was asked one second after the automatic
    // pick-up started, and the main's "I've handed it on to continue" and a Chrome notice were said 20 s into it, before any answer.
    if (this.going.length || this.now() < this.handingUntil) return;
    if (!this.items.length || this.asked || this.d.floorBusy() || floor.open()) return;
    this.asked = true;
    this.show();
    const done = new Set(askedCuts(this.d.home));
    const fresh = this.items.filter((i) => !done.has(cutKey(i)));
    if (!fresh.length) return;
    markAsked(fresh.map(cutKey), this.d.home);
    const q = this.question(fresh);
    floor.asked({ id: "resume", kind: "resume", text: q, by: RESUME_BY, data: { items: fresh } });
    this.d.speak(q, RESUME_BY);
  }

  who(i: CutItem) { return i.kind === "role" ? i.task.role : this.ko() ? "따로 도는 일" : "Detached job"; }
  goal(i: CutItem) { return i.kind === "role" ? i.task.goal : i.name; }
  why(i: CutItem) {
    const c = i.kind === "role" ? i.task.cut : "restart";
    return this.ko() ? (c === "limit" ? "토큰 한도" : c === "crash" ? "세션이 멈춤" : "다시 켜짐") : (c === "limit" ? "usage limit" : c === "crash" ? "session died" : "restart");
  }

  question(items = this.items): string {
    const n = items.length;
    if (!this.ko()) return n > 1 ? `${n} pieces of work were cut off (${items.map((i) => this.who(i)).join(", ")}). Shall I pick them up?` : `${this.who(items[0])}'s "${this.goal(items[0])}" was cut off. Shall I pick it up?`;
    if (n > 1) return `지난번에 하다 끊긴 일이 ${n}개 있어요(${[...new Set(items.map((i) => this.who(i)))].join(", ")}). 이어서 할까요?`;
    const i = items[0];
    return `지난번에 ${this.who(i)}의 '${this.goal(i)}' 일이 ${this.why(i) === "토큰 한도" ? "토큰 한도로 " : ""}끊겼어요. 이어서 할까요?`;
  }

  /** "continue the cut-off work" with nothing in the box: the record is read again and what is cut now is continued. */
  private async lookAgain(how: string) {
    const found = await (this.d.find ?? (() => findCut({ home: this.d.home })))().catch(() => [] as CutItem[]);
    const s = splitAuto(found, { home: this.d.home, now: this.d.now?.(), on: false }); // folded only: the user asked, no caps
    for (const i of s.folded) if (i.kind === "role") try { taskLog.record({ ...i.task, answered: "continued" }); } catch {}
    this.d.log?.(`  (looked for cut-off work again: ${s.ask.length})`);
    if (!s.ask.length) { this.d.speak(this.ko() ? "지금 이어서 할 끊긴 일은 없어요." : "There is no cut-off work to pick up.", ""); return; }
    this.items = s.ask;
    this.go(how);
  }

  /** A press in Aide's box ("resume:go" / "resume:drop"). */
  press(id: string): boolean {
    floor.answered("resume");
    if (!this.items.length) return false;
    if (id === "resume:go") { this.go("button"); return true; }
    if (id === "resume:drop") { this.drop(); return true; }
    return false;
  }

  go(how = "button", only?: CutItem[]) {
    const lost = this.items.filter((i) => this.failed.has(cutKey(i))); // "Couldn't continue" before this press
    const l = this.take(only);
    for (const i of l) if (i.kind === "role") try { taskLog.record({ ...i.task, answered: "continued" }); } catch {}
    this.handOn(l, how, l.filter((i) => lost.includes(i)));
    if (l.length && l.every((i) => i.kind === "job" && !this.items.includes(i))) this.d.speak(this.ko() ? "이어서 돌렸어요." : "Picked it up again.", "");
  }

  drop(only?: CutItem[]) {
    const l = this.take(only);
    for (const i of l) {
      if (i.kind === "role") try { taskLog.record({ ...i.task, answered: "dropped", summary: `${i.task.summary ?? ""}${i.task.summary ? "\n" : ""}${L("(끊긴 뒤 사용자가 그만두기로 했어요)", "(You chose to stop it after it was cut off)")}` }); } catch {}
      else answerJob(i.name, i.key, this.d.home);
    }
    this.d.speak(this.ko() ? "네, 그만둘게요." : "Okay, dropped.", "");
  }

  snooze() { this.later = true; this.show(); }

  private take(only?: CutItem[]): CutItem[] {
    const l = only ? this.items.filter((i) => only.includes(i)) : this.items;
    this.items = this.items.filter((i) => !l.includes(i)); this.asked = false; this.later = false;
    for (const i of l) this.failed.delete(cutKey(i));
    this.show();
    return l;
  }

  private show() {
    const going = this.going.map((g) => ({ who: this.who(g.item), goal: this.goal(g.item) }));
    const lost = (i: CutItem) => this.failed.has(cutKey(i));
    this.d.patch(this.items.length || going.length ? {
      count: this.items.length,
      items: this.items.map((i) => ({ who: this.who(i), goal: this.goal(i), why: lost(i) ? (this.ko() ? "이어 하지 못함" : "not picked up") : this.why(i) })),
      asked: this.asked, later: this.later,
      ...(going.length ? { going } : {}),
      ...(this.items.length && this.items.every(lost) ? { failed: true } : {}),
    } : null);
  }
}

/** run-detached resume, in its own process (it starts the job detached and returns) */
function runResume(file: string) {
  if (!existsSync(file)) throw new Error(`Not found: ${file}`);
  spawn(file, ["resume"], { detached: true, stdio: "ignore", cwd: join(file, "..") }).unref();
}
