// While a question is open, the box does not turn to "thinking" (2026-12-09, reason: don't switch to thinking while waiting for an answer).
// That day, Aide asked "Should I remember this rule in the 'me' drawer?", and 24 seconds later the PM's done notification arrived and main ran a turn in the background
// (the task-notification turn in cc/main.ts). For every tool line in that turn, coworker.ts wrote the box as "thinking", and when busy the box app
// hid the answer buttons (Yes · No · Answer directly, Overlay.swift QuickAnswers) and showed three dots.
// Rules (fixed in code, test scripts/test-answer-wait.mts):
//  - While a question the user heard is waiting for an answer (src/floor.ts current(): no other talk was heard, and it isn't yet closed by
//    a reply · button · 60 quiet seconds), work the user didn't start (a role's done notification, tools running in the background) cannot turn the box to "thinking": it stays in its resting state.
//  - A turn where the user speaks or presses a button (userTurn) becomes "thinking" as usual: thinking after being answered is right.
//  - When the question leaves its spot (answer, 60 quiet seconds), the deferred "thinking" shows then (Watch): coworker.ts keeps the desired state (lastMode)
//    separately and writes it again.
import * as floor from "./floor.js";

type Q = (floor.Question & { stale?: boolean }) | null;
const BUSY = new Set(["thinking", "tool", "working"]);

/** There is a question waiting for an answer, and the current turn isn't the user's */
export function waiting(userTurn: boolean, q: Q = floor.current()): boolean {
  return !userTurn && !!q && !q.stale;
}

/** State to write to the box: while a question is waiting for an answer, busy states become the resting state ("idle") */
export function boxMode(mode: string, userTurn: boolean, q: Q = floor.current()): string {
  return BUSY.has(mode) && waiting(userTurn, q) ? "idle" : mode;
}

/** Signals once when the question has left its spot (coworker.ts writes the box again then: so the deferred "thinking" shows) */
export class Watch {
  private was = false;
  /** true if the wait just ended */
  ended(userTurn: boolean, q: Q = floor.current()): boolean {
    const now = waiting(userTurn, q);
    const out = this.was && !now;
    this.was = now;
    return out;
  }
}
