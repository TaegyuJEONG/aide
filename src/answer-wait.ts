// 물음이 열려 있는 동안 상자는 "생각 중"이 되지 않는다 (2026-12-09, 이유: 답을 기다리는 동안에는 생각 중으로 바꾸지 않는다).
// 그날 에이드가 "이 규칙을 '나' 서랍에 기억해 둘까요?"라고 묻고 24초 뒤 PM의 끝 알림이 와서 메인이 뒤에서 한 차례를 돌았다
// (cc/main.ts의 task-notification 차례). 그 차례의 도구 줄마다 coworker.ts가 상자를 "thinking"으로 썼고, 상자 앱은 바쁠 때
// 답 버튼(네 · 아니요 · 직접 답하기, Overlay.swift QuickAnswers)을 숨기고 점 세 개를 보였다.
// 규칙 (코드로 고정, 시험 scripts/test-answer-wait.mts):
//  - 사용자가 들은 물음이 답을 기다리는 동안(src/floor.ts current(): 딴 말을 듣지 않았고, 대답 · 버튼 · 조용한 60초로 아직 안
//    닫힘) 사용자가 시작하지 않은 일(역할의 끝 알림, 뒤에서 도는 도구)은 상자를 "생각 중"으로 바꾸지 못한다: 쉬는 모양 그대로.
//  - 사용자가 말하거나 버튼을 누른 차례(userTurn)는 그대로 "생각 중"이 된다: 대답한 뒤에 생각하는 것은 맞다.
//  - 물음이 자리를 비우면(대답, 조용한 60초) 미뤄 둔 "생각 중"이 그때 보인다 (Watch): coworker.ts는 바라는 모양(lastMode)을
//    따로 들고 있다가 다시 쓴다.
import * as floor from "./floor.js";

type Q = (floor.Question & { stale?: boolean }) | null;
const BUSY = new Set(["thinking", "tool", "working"]);

/** 답을 기다리는 물음이 있고, 지금 차례가 사용자의 것이 아니다 */
export function waiting(userTurn: boolean, q: Q = floor.current()): boolean {
  return !userTurn && !!q && !q.stale;
}

/** 상자에 쓸 모양: 물음이 답을 기다리는 동안 바쁜 모양은 쉬는 모양("idle")으로 */
export function boxMode(mode: string, userTurn: boolean, q: Q = floor.current()): string {
  return BUSY.has(mode) && waiting(userTurn, q) ? "idle" : mode;
}

/** 물음이 자리를 비운 때를 한 번 알린다 (coworker.ts가 그때 상자를 다시 쓴다: 미뤄 둔 "생각 중"이 보이게) */
export class Watch {
  private was = false;
  /** 방금 기다림이 끝났으면 true */
  ended(userTurn: boolean, q: Q = floor.current()): boolean {
    const now = waiting(userTurn, q);
    const out = this.was && !now;
    this.was = now;
    return out;
  }
}
