// First greeting after being restarted (2026-12-09, reason: a short greeting only on a restart).
// Rules (fixed in code, test scripts/test-restart-brief.mts):
//  - Done once, only when Aide came up from a restart it planned itself (when boot in src/restart-view.ts found the restart record). Not on an ordinary start.
//  - Numbers are not counted anew; already restored values are used: finished tasks = tasks finished after the restart was called (src/tasks.ts), tasks being continued =
//    tasks src/resume.ts found to hand over again, now waiting to be heard = reports taken over by src/inbox.ts.
//  - If a question awaiting an answer is open (src/floor.ts open), or it is speaking or it is the user's turn, it waits without speaking: the box is left alone so the answer buttons stay
//    (src/answer-wait.ts). If it couldn't speak for more than 3 minutes, the greeting is stale and is dropped.
import type { Task } from "./tasks.js";

export const BRIEF_BY = "aide:brief";
export const BRIEF_STALE_MS = 3 * 60_000;
export type Counts = { done: number; resuming: number; waiting: number };

/** Number of tasks that finished on their own after the restart was called (since) (interrupted tasks and failures are not counted) */
export function countDone(tasks: Task[], since: number): number {
  return tasks.filter((t) => t.status === "done" && !t.cut && Date.parse(t.at) >= since).length;
}

export function briefText(c: Counts, ko = true): string {
  if (!ko) {
    const a = c.done > 0 ? `${c.done} finished, ` : "";
    const b = c.resuming > 0 ? `${c.resuming} being picked up again.` : "nothing in progress.";
    const w = c.waiting > 0 ? ` ${c.waiting} waiting to be heard.` : "";
    return `I'm back. ${a}${b}${w}`;
  }
  const a = c.done > 0 ? `끝난 일 ${c.done}개가 있고, ` : "";
  const b = c.resuming > 0 ? `이어서 하는 일은 ${c.resuming}개예요.` : "진행 중인 일은 없어요.";
  const w = c.waiting > 0 ? ` 지금 듣기 대기는 ${c.waiting}개예요.` : "";
  return `다시 켜졌어요. ${a}${b}${w}`;
}

export class RestartBrief {
  private armed = false;
  private text: string | null = null;
  private at = 0;
  constructor(private d: {
    /** Whether this start continues a restart that Aide planned */
    restarted: boolean;
    speak: (text: string) => void;
    /** When it is okay to speak: it is not the user's turn, not speaking, and not processing a turn */
    quiet: () => boolean;
    /** A question awaiting an answer is open (src/floor.ts open) */
    asking: () => boolean;
    ko?: () => boolean;
    now?: () => number;
  }) {}
  private now() { return this.d.now ? this.d.now() : Date.now(); }
  /** Received only once (even if the box comes up again and ready arrives again, it does not greet again) */
  arm(c: Counts): boolean {
    if (this.armed || !this.d.restarted) return false;
    this.armed = true;
    this.text = briefText(c, this.d.ko ? this.d.ko() : true);
    this.at = this.now();
    return true;
  }
  pending() { return this.text !== null; }
  tick() {
    if (this.text === null) return;
    if (this.now() - this.at > BRIEF_STALE_MS) { this.text = null; return; }
    if (this.d.asking() || !this.d.quiet()) return;
    const t = this.text; this.text = null;
    this.d.speak(t);
  }
}
