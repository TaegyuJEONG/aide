// Questions put to the user, in the order they were heard (2026-12-07). It replaces the guesses that grew around each asker
// (the inbox's and the resume's own yes lists, the salary's yes words, the judge's 3-minute window, the question-mark
// readers): that day a Writer's salary question that had only ARRIVED counted as the newest, and the user's "yes" to the
// Career Coach's "Shall I apply?" approved a salary figure (a salary is no longer asked since D32, cc/salary.ts). The rules, all in code:
//  1. An answer belongs to the question the user last HEARD. Whoever asks registers its question here when it says it
//     (asked()); one question is out at a time, and while it waits nobody asks another (open()).
//  2. A button answers its own box, whatever was heard last (the box calls answered()).
//  3. Only a bare yes or no is taken by code (reply(); the one list is below). Other words go to the main with a note of
//     the question just heard (note()); the main answers or skips it with its `question` tool (act()).
//  4. Other words are not an answer, and a question is said once (D38, 2026-12-07 what was asked once is not asked again): after
//     them it is never said again; once quiet it leaves the floor (tick()), and its box or the inbox still holds it.
/** tell: "explain it in words" to the question "look around or explain it in words" (data.choice) */
export type Act = "yes" | "no" | "skip" | "later" | "now" | "close" | "tell";
/** memory: "Shall I remember this?", asked by code with the line it would save (data), cc/memask.mjs.
 *  report: a report read aloud that ends on a question no role box holds (its role's question was from before a restart, or
 *  already closed). It holds the floor like any other (D46, src/inbox.ts deliver).
 *  stoproles: "Also stop the N background coders?" after a bare "stop" (D100, src/coworker.ts). */
export type Kind = "inbox" | "resume" | "role" | "judge" | "main" | "box" | "fresh" | "report" | "cleanup" | "memory" | "login" | "stoproles";
export type Question = { id: string; kind: Kind; text: string; who?: string; by?: string; data?: any; /** which one the user named (the main's `question` tool) */ which?: string;
  /** leaves the floor after this long of quiet with no answer (the main's own questions and offers, MAIN_HOLD_MS) */ holdMs?: number;
  /** held only while it is judged (src/ask-end.ts holdForAnswer): when it turns out to ask nothing, the question it covered
   *  comes back. 2026-12-09: a report read aloud ended "… Shall I hand it to the coder?"; 13 s later the main said "… I've handed
   *  it over to continue." (an automatic turn, not the user's answer), its judged hold took the floor over the report's question and,
   *  judged as asking nothing, left the floor empty; the next role's report came in 55 s after the question. */ provisional?: boolean };
/** How long Aide's own question or offer keeps other questions and reports back while nobody talks (2026-12-09,
 *  chosen from measured answer times). Measured on 39 of the main's questions in the past sessions: the user started answering
 *  (Aide's speech taken off) 4 s after it at the median, 12 s at p75, 38 s at p90, 94 s at most. */
export const MAIN_HOLD_MS = 60_000;
/** an owner acts on its questions: what was done (one line), or false when it cannot */
export type Owner = (a: Act, q: Question, how: string) => string | false | { /** nothing done: why, for the main */ no: string };

export const YES = /^(네|넵|예|응|어|그래|그래요|좋아|좋아요|오케이|ok|okay|yes|yep|sure)[\s.!~요]*$/i;
export const NO = /^(아니|아니요|아니오|아뇨|아니야|no|nope)[\s.!~요]*$/i;
export const bare = (text: string): "yes" | "no" | null => { const t = String(text ?? "").trim(); return YES.test(t) ? "yes" : NO.test(t) ? "no" : null; };

import { viewChoice } from "./show.js";

type Heard = Question & { at: number; stale: boolean; quietSince?: number };
let heard: Heard | null = null;
/** the unanswered question a provisional one was put over (it comes back when that one asks nothing) */
let under: Heard | null = null;
const owners = new Map<Kind, Owner>();
/** what the last words were taken as (cc/main.ts reads it in the same turn) */
let last: { words: string; q: Question; answer: "yes" | "no" | "tell" | null; fresh: boolean } | null = null;

export function own(kind: Kind, fn: Owner) { owners.set(kind, fn); }

const watchers: ((q: Question) => void)[] = [];
/** Told of every question that goes out (first run: its waiting send question closes then). */
export function onAsked(fn: (q: Question) => void) { watchers.push(fn); }

/** The question went out to be said now: answers go to it. */
export function asked(q: Question, now = Date.now()) {
  for (const fn of watchers) fn(q);
  // over another provisional one, the question under both stays the one to bring back
  under = !q.provisional ? null : heard && !heard.stale && heard.id !== q.id && !heard.provisional ? heard : under;
  heard = { ...q, at: now, stale: false };
}
/** The provisional one was judged to ask: it is the question now, the one it covered is over (the user hears the newest). */
export function confirm(id: string) { if (heard?.id === id) { heard.provisional = false; under = null; } }
/** the question a provisional one covers (tests, the record) */
export const covered = (): Question | null => under;

/** the question the user heard and has not answered */
export const current = (): Question | null => heard;
/** a question waits for its answer: nobody asks another */
export const open = () => !!heard;

/** It was answered or settled some other way (its button, the role took the answer, its report was skipped). */
export function answered(id: string) {
  if (heard?.id !== id) { if (under?.id === id) under = null; return; }
  // a provisional hold that asks nothing: the question under it is still waiting for its answer (its quiet counts anew)
  heard = heard.provisional && under ? { ...under, quietSince: undefined } : null;
  under = null;
}
/** Takes matching questions off the floor, the covered one too (a stop closes the send questions, coworker.ts stopAll). */
export function drop(match: (q: Question) => boolean) {
  if (under && match(under)) under = null;
  if (heard && match(heard)) { heard = null; under = null; }
}
/** Speech was cut before this question was heard (kind: whose). */
export function unheard(kind?: Kind) { if (heard && (!kind || heard.kind === kind)) { heard = null; under = null; } }
/** the box restarted: nothing is out loud any more */
export function reset() { heard = null; under = null; last = null; }

/** The user's words. A bare yes/no to a question with an owner is done here ("took"); anything else is left to the main
 *  (cc/main.ts reads taken()). Other words make the heard question stale (it leaves the floor once quiet). */
export function reply(words: string): { took: string } | null {
  last = null;
  under = null; // the user spoke after both: the newest is the one answered, the one under it is not brought back
  const q = heard;
  if (!q) return null;
  // after other words a bare yes/no no longer counts for it (rule 4): the main has it
  // "look around or explain it in words": its own whole short answers too ("말로 해 줘" = "tell me in words", "둘러보자" = "let's look around")
  const pick = q.data?.choice ? viewChoice(words) : null;
  const answer = q.stale ? null : pick === "show" ? "yes" as const : pick === "tell" ? "tell" as const : bare(words);
  last = { words, q, answer, fresh: !q.stale };
  if (!answer) { q.stale = true; return null; }
  heard = null;
  // code acts only on its own questions (the inbox's, the resume's, "Shall I open a new one?"); a yes to a role, the judge or the main goes on to
  // cc/main.ts, which knows whose it is (taken())
  const fn = q.kind === "inbox" || q.kind === "resume" || q.kind === "fresh" || q.kind === "cleanup" || q.kind === "memory" || q.kind === "login" || q.kind === "stoproles" ? owners.get(q.kind) : undefined;
  const done = fn ? fn(answer, q, words) : false;
  return typeof done === "string" ? { took: done } : null;
}

/** In the same turn: what these words were taken as (null: nothing was heard, or other words came since). */
/** what the last words replied to (cc/memask.mjs answer) */
export const lastReply = () => last;
/** the question the user's last words were a reply to (stale or not): a work started from those words follows it */
export const lastQuestion = (): Question | null => last?.q ?? null;
export function taken(words: string) { return last && last.words === words ? last : null; }

/** The main's `question` tool. */
export function act(id: string, action: string, how = "main", which = ""): string {
  const a = (["yes", "no", "skip", "later", "now", "close", "tell"] as Act[]).find((x) => x === action);
  if (!a) return "action must be one of yes, no, skip, later, now, close, tell.";
  const q: Question | null = heard && (heard.id === id || heard.kind === id) ? heard : null;
  // close: the whole box goes, whatever its state (running, asking, done). Its owner is whoever draws the boxes (coworker.ts)
  const kind = (a === "close" ? "box" : q?.kind ?? (owners.has(id as Kind) ? id : "role")) as Kind;
  const fn = owners.get(kind);
  const done = fn ? fn(a, a === "close" ? { id, kind, text: "" } : { ...(q ?? { id, kind, text: "" }), ...(which ? { which } : {}) }, how) : false;
  if (done === false) return `Can't do ${a} on "${id}". The question last heard: ${heard ? `${heard.id} (${heard.text})` : "none"}`;
  if (typeof done !== "string") return done.no;
  if (q) heard = null;
  return done;
}

/** For the main, with the user's words: the question just heard. */
export function note(): string {
  const l = last, q = l?.q;
  if (!q) return "";
  const head = `[Previous question: the last question the user heard] ${q.who ?? q.kind} (id: ${q.id}): ${q.text}`;
  if (l!.answer) return `${head}\nWhat the user just said is the answer to that question.`;
  return `${head}\nIf what was just said answers that question, close it with the question tool (yes/no, skip if they don't want to hear the report, later if it's for later). If it's about something else, leave that question and respond only to what was just said. Don't bring that question up and ask it again: it's still in the box.`;
}

/** Every few hundred ms: once nobody talks, a question that got other words leaves the floor. It is not said again.
 *  A question with holdMs leaves it too after that long of quiet with no answer (it stays wherever it is shown). */
export function tick(quiet: boolean, now = Date.now()) {
  if (heard?.stale && quiet) { heard = null; under = null; return; }
  if (!heard?.holdMs) return;
  if (!quiet) { heard.quietSince = undefined; return; }
  heard.quietSince ??= now;
  if (now - heard.quietSince >= heard.holdMs) { heard = null; under = null; }
}
