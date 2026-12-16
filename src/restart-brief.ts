// 다시 켜진 뒤의 첫 인사 (2026-12-09, 이유: 다시 시작했을 때만 짧은 인사).
// 규칙 (코드로 고정, 시험 scripts/test-restart-brief.mts):
//  - 에이드가 계획해서 다시 켜져 켜졌을 때(src/restart-view.ts boot가 다시 켜기 기록을 찾았을 때)만 한 번 한다. 평소 켜짐에는 하지 않는다.
//  - 숫자는 새로 세지 않고 이미 복원된 값을 쓴다: 끝난 일 = 다시 켜기를 부른 뒤 끝난 일(src/tasks.ts), 이어서 하는 일 = src/resume.ts가
//    찾아 이어 맡길 일, 지금 듣기 대기 = src/inbox.ts가 이어받은 보고.
//  - 답을 기다리는 물음이 열려 있거나(src/floor.ts open) 말하는 중·사용자 차례면 말하지 않고 기다린다: 상자를 건드리지 않아 답 버튼이 남는다
//    (src/answer-wait.ts). 3분 넘게 못 말했으면 낡은 인사라 버린다.
import type { Task } from "./tasks.js";

export const BRIEF_BY = "aide:brief";
export const BRIEF_STALE_MS = 3 * 60_000;
export type Counts = { done: number; resuming: number; waiting: number };

/** 다시 켜기를 부른 뒤(since) 스스로 끝난 일의 수 (끊긴 일·실패는 세지 않는다) */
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
    /** 이번 켜짐이 에이드가 계획한 다시 켜기를 이은 것인가 */
    restarted: boolean;
    speak: (text: string) => void;
    /** 말해도 되는 때: 사용자 차례도, 말하는 중도, 차례 처리 중도 아니다 */
    quiet: () => boolean;
    /** 답을 기다리는 물음이 열려 있다 (src/floor.ts open) */
    asking: () => boolean;
    ko?: () => boolean;
    now?: () => number;
  }) {}
  private now() { return this.d.now ? this.d.now() : Date.now(); }
  /** 한 번만 받는다 (상자가 다시 떠서 ready가 또 와도 다시 인사하지 않는다) */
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
