import { L } from "./lang.mjs";
// What a restart must not bring back (rule: a restart carries on the state from before it, what is already over does not come back, and what is said
// is fitted to the moment it is heard).
//
// Seen that evening: the Coder's report "… Shall I build up to the box now and restart?" waited unheard, Aide was restarted for that
// very reason from another report, and after the restart "Listen now" read the question again word for word. Sixteen question
// cards came back too, among them the PM's "Shall I remove direct digging from the main and … start?", whose yes had already started the
// Coder that answered it (the inbox's follows), and "Shall I still restart now?" from before the restart.
//
// Only facts code holds, no model (like D65): a report is over when
//  - followed: a later work was started from it (tasks.jsonl "follows", written when the work starts): it is not read aloud
//    again. Its question is NOT closed by this (2026-12-10, D85): a work started while a question was open is not an answer
//    to it. Seen 12-09: the PM asked "Shall I hand it to the Coder as it is …?", the user only asked to see a mock-up, the Designer started
//    from that question, and at the next start the whole question was closed as handed; its other steps went to no one.
//    A question closes on an answer (src/cc/main.ts settle, the box's buttons) or when it is past (restarted);
//  - restarted: it asks to restart Aide (or to build and restart) and Aide has started since it was asked.
// A report that only says a restart is still needed ("It applies once you restart") keeps its other words and gets one line, "I restarted
// Aide after that." Its other question, if any, stays.
// Used at start (cards, open questions and the waiting reports kept from before) and again the moment a report is read
// (src/inbox.ts deliver), so what changed while it waited is said as it is now.

/** a question that asks to restart Aide, or to build the box and restart */
export const RESTART_ASK = /(다시|새로)\s*켤까요|지금\s*켤까요|그래도\s*(지금\s*)?켤까요|(끝나면|끝난\s*뒤에?)\s*켤까요|다시\s*켜도\s*될까요|재시작할까요|빌드해서\s*(다시\s*)?켤까요|restart (it|aide)\s*(now)?\?/i;
/** words that say a restart is still to come, as a condition ("다시 켜면 적용돼요", it applies once you restart): still true after it, so the sentence stays
 *  and one line says it happened */
export const RESTART_DUE = /다시\s*켜(면|야)|다시\s*켠\s*뒤|켜야\s*(적용|반영|작동|보여)|restart to apply/i;
/** words that say Aide is not restarted yet, or that it is about to be (once the main's "The parallel rule is in, so I'll
 *  restart everything up to the box app." waited in the inbox, the restart came, and "Listen now" read the promise after it; another time "I haven't
 *  committed or restarted yet, so it isn't applied on the screen right now." was read after a restart with the new line after it). After a
 *  restart these are false: the sentence goes, and the line stands where it was. */
export const RESTART_STALE = /다시\s*켜지\s*않|안\s*켜(서|고|았)|켜기\s*전|적용\s*전이|(다시|새로)\s*켤게요|(다시|새로)\s*켜겠|재시작할게요|다시\s*켜(는|고\s*있)|(I'll|I will|going to) restart|not restarted yet|before (a|the) restart/i;
const LINE_KO = L("그 뒤에 에이드를 다시 켰어요.", "Aide was restarted after that."), LINE_EN = "Aide has been restarted since.";

export type Follower = { id: string; who: string; at: number };
export type Facts = {
  /** when this Aide started (what was asked before it was asked before a restart) */
  bootAt: number;
  /** task id → the first later work started from it */
  followers: Map<string, Follower>;
  ko?: boolean;
};
export type Verdict =
  /** nothing to change */
  | { kind: "keep" }
  /** over: a report a later work was started from (followed: nowText only) or a question that is past (restarted). text:
   *  what is left to tell, when there is any */
  | { kind: "over"; why: "followed" | "restarted"; by?: string; text?: string }
  /** still to tell, with a line about what changed */
  | { kind: "note"; text: string };

type Rec = { id: string; follows?: string; at: string; role?: string; pack?: string };

/** task id → the first work started from it, from the task records (tasks.ts latest()) */
export function followersOf(tasks: Rec[]): Map<string, Follower> {
  const m = new Map<string, Follower>();
  for (const t of tasks) {
    if (!t.follows || t.follows === t.id) continue;
    const at = Date.parse(t.at) || 0;
    const was = m.get(t.follows);
    if (!was || at < was.at) m.set(t.follows, { id: t.id, who: [t.pack, t.role].filter(Boolean).join(" ") || "Aide", at });
  }
  return m;
}

/** sentences, each with its end mark */
export function sentences(text: string): string[] {
  return String(text ?? "").split(/(?<=[.?!。？！])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}
const isQuestion = (s: string) => /[?？]\s*$|까요\s*[.?]?$/.test(s);

/** The spoken part of a report (before "§") ends asking: a proposal waiting for a yes, not work done. */
export function endsAsking(text: string): boolean {
  const ss = sentences(String(text ?? "").split("§")[0]);
  return ss.length > 0 && isQuestion(ss[ss.length - 1]);
}

/** A question whose yes means work is to be done by someone ("…맡길까요?" (shall I hand it off?), "…고칠까요?" (shall I fix it?), "…할까요?" (shall I do it?)). Not a restart
 *  (the main does it with its tool) and not "둘러볼까요?" (shall we take a tour?) (code shows it). */
export function asksToDo(question: string): boolean {
  const q = String(question ?? "").trim();
  if (!isQuestion(q) || RESTART_ASK.test(q) || /둘러\s?볼까요|보여\s?드릴까요|말로\s?설명할까요|or just tell you\?|want a tour\?/i.test(q)) return false;
  return /(맡길|맡겨도\s*될|시작할|만들|고칠|넣을|바꿀|적용할|진행할|구현할|정리할|지울|옮길|합칠|붙일|더할|뺄|쓸|적을|올릴|돌릴|할)까요/.test(q);
}

/** A question or report of `task`, asked at `at`, as things stand now. The same text settled twice comes out the same (the
 *  start's refresh writes it back, and the moment it is read settles it again: once the line was said twice). */
export function settle(x: { task?: string; text: string; at: number }, f: Facts): Verdict {
  const ko = f.ko !== false;
  if (!(x.at < f.bootAt)) return { kind: "keep" };
  const line = ko ? LINE_KO : LINE_EN;
  const was = sentences(x.text);
  const ss = was.filter((s) => s !== LINE_KO && s !== LINE_EN);
  const due = ss.some((s) => RESTART_DUE.test(s));
  // a question that asks for the restart: by the words, or "켤까요" (shall I turn it on?) after words that say one is due
  const restartAsk = (s: string) => isQuestion(s) && (RESTART_ASK.test(s) || (due && /켤까요|켜도\s*될까요/.test(s)));
  const asked = ss.some(restartAsk);
  const out: string[] = [];
  let at = -1;
  for (const s of ss) {
    if (restartAsk(s) || (!isQuestion(s) && RESTART_STALE.test(s))) { if (at < 0) at = out.length; continue; }
    out.push(s);
  }
  // nothing false and no condition left: as it is (with the line, when an earlier settle put it there)
  if (at < 0 && !due) return { kind: "keep" };
  // where a false sentence stood; else after the body, before a closing question (still the last thing heard)
  if (at < 0 || at === out.length) at = out.length && isQuestion(out[out.length - 1]) ? out.length - 1 : out.length;
  const told = out.length > 0;
  out.splice(at, 0, line);
  if (asked || !told) return { kind: "over", why: "restarted", ...(told ? { text: out.join(" ") } : {}) };
  return { kind: "note", text: out.join(" ") };
}

/** A waiting report a later work was started from: not read aloud again (the work it started says what is new). Only for
 *  reports: its question stays open (settle never closes on this, D85). */
export function followedSince(x: { task?: string; at: number }, f: Facts): (Verdict & { kind: "over" }) | null {
  const fol = x.task ? f.followers.get(x.task) : undefined;
  return fol && fol.at >= x.at ? { kind: "over", why: "followed", by: fol.who } : null;
}

/** The text to say for a waiting report now, or null when it is over and has nothing left to tell. */
export function nowText(x: { task?: string; text: string; at: number }, f: Facts): { text: string | null; over?: Verdict & { kind: "over" } } {
  const v = followedSince(x, f) ?? settle(x, f);
  if (v.kind === "keep") return { text: x.text };
  if (v.kind === "note") return { text: v.text };
  return { text: v.why === "restarted" ? v.text ?? null : null, over: v };
}

/** Of waiting reports linked by "follows" (a work started from another's question or report), only the newest of each chain
 *  stays; the others are the ones it replaced. Chains go through tasks no longer waiting too (the records' follows). */
export function chains<T extends { task?: string; follows?: string; at: number }>(items: T[], parentOf: (task: string) => string | undefined): { keep: T[]; replaced: Map<T, T> } {
  const root = (t?: string) => {
    const seen = new Set<string>();
    let r = t;
    while (r && !seen.has(r)) { seen.add(r); const p = parentOf(r); if (!p) break; r = p; }
    return r;
  };
  const by = new Map<string, T[]>();
  for (const i of items) {
    const r = i.task ? root(i.follows ?? i.task) : undefined;
    if (!r) continue;
    by.set(r, [...(by.get(r) ?? []), i]);
  }
  const replaced = new Map<T, T>();
  for (const g of by.values()) {
    if (g.length < 2) continue;
    const newest = g.reduce((a, b) => (b.at >= a.at ? b : a));
    for (const i of g) if (i !== newest) replaced.set(i, newest);
  }
  return { keep: items.filter((i) => !replaced.has(i)), replaced };
}
