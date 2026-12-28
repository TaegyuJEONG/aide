// Finished work waits its turn (2026-12-06, the user asked for this). Seen in the log the same day: Aide's answer ended, a role ended 0.3 s
// later, and its report was spoken right behind the answer with no room for the user's reply.
// One at a time (2026-12-07; rule: answers got mixed, so reports queue, and the next work is asked about only after one is finished). Seen that day: "yes" read every waiting report in
// one breath, one of them ending in a question; and a role that ended while the user's question was being answered was told
// as the answer.
//
// The main's retelling of a role's end report comes here instead of being spoken (cc/main.ts report()). It is a line:
//  - nothing going on (nobody talks, nothing is said, Aide waits for no answer, the user waits for no answer): said now;
//  - otherwise it waits. Once the floor is free, Aide asks once, in one sentence, and the box lists what waits.
//  - a report is asked about aloud once, ever (D38, 2026-12-07 what was asked once is not asked again): not again when ignored,
//    when another report arrives, or after a restart. It stays in the box's list, each with "Hear now · Skip", and the
//    user takes any of them when they want, by the button or by naming it ("let me hear the designer's", the `question` tool's which).
//  - a report with something to see (src/show.ts) is always asked about first, once; the yes shows it on screen at once.
//  - one report is said per "yes". If more wait, Aide asks "Next, do you want to hear … too?" and says nothing more until answered.
//  - the answer to what the user asked (the thinker, a pressed button) goes to the front and is said without asking.
//  - while that answer has not come, and while a question is out loud (src/floor.ts), no other report is said or asked.
//  - a report read aloud that ends on a question holds the floor itself when no role box holds that question (D46,
//    rule: while an answer is awaited, nothing else is asked). Once a report kept from
//    before a restart ("… shall I make it this way?") was taken from the list; its role's question had gone with the restart, so
//    nothing held the floor, and 19 s later another role ended and the inbox asked "… is done. Do you want to hear the report now?"
//    before the user had answered. The record's "say" line by aide:report at arrival is not speech ("spoken" is).
//  - a second report of work already heard once (the user asked the role more) is asked about as a new report of that
//    work, not as "… the work is done" again.
//  - the inbox's question is a question like any other (src/floor.ts): a bare yes reads the next report, a bare no
//    leaves them in the box; other words go to the main, which may read (now), leave (later) or skip it with its
//    `question` tool. (Once an "already done" reply to the inbox's question went to the main,
//    which said it would skip but had no way to reach the inbox; the report stayed and was read anyway.)
//  - skip (the main's tool, or the box's "Skip"): out of the line unread. Work that code sees is over (the application
//    was sent, cc/main.ts watchSent → "work_done", only for a Writer that asks nothing) leaves by itself (settled).
//    Either way the report stays in the record (an "inbox_skip" event in the history; the role's own record keeps it).
import { L } from "./lang.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { emit, live } from "./events.js";
import * as floor from "./floor.js";
import { holdForAnswer, type Verdict } from "./ask-end.js";
import { choiceQuestion, reportKind, viewMode, type Show, type Way } from "./show.js";
import { chains } from "./settled.js";
import { enOnly } from "./en-guard.mjs";

export type InboxItem = { text: string; who: string[]; at: number; title?: string; answer?: boolean; /** something to see (src/show.ts): never read out or put on screen before the user says yes */ show?: Show; /** the user already asked to see this one */ consented?: boolean; /** the role's task id: which box's question this report reads out (src/asks.ts) */ task?: string; /** its row in the box */ key?: string; /** already asked about aloud, or seen and left in the list: never asked about again */ asked?: boolean; /** the task this one was asked from (a follow-up question started from that role's box or report): code wrote it when it handed the work over (cc/main.ts) */ follows?: string; /** how many waiting reports of the same work this one replaced (said as one line before it) */ replaces?: number };
/** How long a waiting report is kept across Aide's restarts (2026-12-06; rule: after a restart the finished work
 *  "2 finished tasks" should be asked about at once, not lost or left silent). */
export const KEEP_MS = 12 * 3600_000;
/** waiting: a question or offer said aloud waits for the user's answer, so nothing here is asked meanwhile (the box shows
 *  "Waiting for an answer" small above the list, 2026-12-09) */
export type InboxView = { count: number; roles: string[]; asked: boolean; later: boolean; waiting?: boolean; items: { id: string; who: string; title: string; /** a checked tour is ready: the row's buttons are "Take a tour · Explain aloud" */ tour?: boolean }[] } | null;
/** a report with a checked tour script (src/show.ts reportKind): the only kind that is shown */
const isReady = (i: { show?: Show }) => reportKind(i.show) === "ready";

/** the marker on the inbox's own question (continuity must not count it as Aide waiting for an answer) */
export const INBOX_BY = "aide:inbox";

// Which words retell which role's report, told by shared letter pairs (code, not the model's own marking).
const grams = (s: string) => {
  const out = new Set<string>();
  for (const w of s.toLowerCase().match(/[0-9a-z가-힣]+/g) ?? []) for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
  return out;
};
/** how much of `part` is found in `whole` (0..1) */
export function overlap(part: string, whole: string): number {
  const a = grams(part), b = grams(whole);
  return a.size ? [...a].filter((g) => b.has(g)).length / a.size : 0;
}
/** the share of a paragraph (by letters) whose sentences are mostly the report's own words */
function share(paragraph: string, report: string): number {
  const l = paragraph.split(/(?<=[.!?。？！])\s+|\n+/).filter((x) => grams(x).size >= 6);
  const all = l.reduce((n, x) => n + x.length, 0);
  return all ? l.filter((x) => overlap(x, report) >= 0.6).reduce((n, x) => n + x.length, 0) / all : 0;
}
/** which of the ended roles these words retell: the closest one, else the oldest */
export function pickEnded(words: string, list: { text: string }[]): number {
  let best = 0, most = 0;
  list.forEach((e, i) => { const s = overlap(e.text, words); if (s > most + 0.05) { best = i; most = s; } });
  return best;
}
/** The main's answer to the user, parted by paragraph: what is its own answer and what retells a role that ended in the
 *  middle of the turn (from: which of `reports`). The prompt asks for "§보고" (report); this holds when the main does not write it. */
export function splitSlip(answer: string, reports: { text: string }[]): { own: string; report: string; from: number[] } {
  const own: string[] = [], rep: string[] = [], from = new Set<number>();
  // the answer comes first and a retold report after it (prompts.ts MAIN "§보고" (report)): once a paragraph is the report, the rest is
  // too, though the main put it in its own words (once the report's question, retold, was taken for the answer and
  // said in place of it; the user's answer, a hand-off, was never said)
  let inReport = -1;
  for (const p of answer.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    const i = reports.findIndex((r) => share(p, r.text) >= 0.5);
    if (i >= 0) inReport = i;
    if (inReport < 0) own.push(p); else { rep.push(p); from.add(i >= 0 ? i : inReport); }
  }
  return { own: own.join("\n\n"), report: rep.join("\n\n"), from: [...from] };
}

/** words that end on a question (the last sentence asks) */
/** The task a new piece of work follows: the role box or the report whose question the user's words answered (code reads
 *  it as the work is handed over; an inbox question is not one, its report is still waiting and the words may be about
 *  anything). "report:<key>" ids are a report without a task. */
export function followOf(q: { kind: string; id: string } | null | undefined): string | undefined {
  return q && (q.kind === "role" || q.kind === "report") && q.id && !q.id.startsWith("report:") ? q.id : undefined;
}
export const endsAsking = (t: string) => /[?？]\s*$/.test(String(t ?? "").trim());

// the role names a user says in Korean, as the boxes write them
const SAID: [RegExp, string][] = [[/디자이너/g, "designer"], [/코더/g, "coder"], [/(애플리케이션\s*)?라이터/g, "writer"], [/(커리어\s*)?코치/g, "coach"], [/피엠/g, "pm"]];
let seq = 0;
const newKey = () => `r${Date.now().toString(36)}-${++seq}`;

export class Inbox {
  items: InboxItem[] = [];
  /** asked about the items now waiting (a new arrival asks again) */
  asked = false;
  /** the user chose "later" */
  later = false;
  /** the report last said (what a cut-off one belongs to) */
  private current: InboxItem | null = null;
  /** works whose report was already read aloud: a later report of the same work is asked about as a new one of it */
  private heardTasks = new Set<string>();
  /** a report was just said: the next question is "Next … too?" */
  private followUp = false;

  constructor(private d: {
    /** someone talks, a turn is being answered, or words are being said (or are held to be said) */
    floorBusy: () => boolean;
    /** the answer to something the user asked is still to come (cc/main.ts answerPending) */
    answerPending?: () => boolean;
    /** say now, past the inbox (by: who the words are from) */
    speak: (text: string, by: string, task?: string) => void;
    patch: (v: InboxView) => void;
    /** the by of a released report */
    reportBy: string;
    ko?: () => boolean;
    log?: (l: string) => void;
    /** the user said yes to a report with something to see (src/show.ts present) */
    show?: (i: InboxItem & { show: Show }) => void;
    /** where waiting reports are kept, so a restart does not lose them (AIDE_HOME/work/inbox.json) */
    file?: string;
    now?: () => number;
    /** the judge of a report's last words (src/ask-end.ts judgeEnd; tests give one that answers at once) */
    askEnd?: (text: string) => Verdict | Promise<Verdict>;
    /** a waiting report of this task was replaced by a newer one: its role box's question is over (cc/main.ts superseded) */
    replaced?: (task: string) => void;
    /** a report of work started from `old`'s box or report came: a heard question there may be overtaken too (box-tidy) */
    followed?: (old: string, task?: string) => void;
    /** a waiting report as things stand now (src/settled.ts): its text to say, or null when it is over (answered by a later
     *  work, or a restart question already past). Asked at start for the kept ones and again the moment one is read. */
    settle?: (i: InboxItem) => { text: string | null; why?: string };
    /** the task a task was started from (tasks.jsonl follows): waiting reports of one chain are told as one (src/settled.ts chains) */
    parentOf?: (task: string) => string | undefined;
    /** what was said aloud (the record: "spoken" lines and the main's own "say"), to tell a waiting report already heard;
     *  default: the live record, which a restart loads back (src/events.ts) */
    events?: () => { type: string; at: number; text?: string; by?: string; task?: string }[];
  }) {
    floor.own("inbox", (a, q) => {
      const heard: string | undefined = q.data?.key;
      if (q.which) { // the user named one ("let me hear the designer's")
        const found = this.find(q.which);
        if (found.length !== 1) return { no: `${found.length ? "Several match" : "No such report is waiting"}. Give a number in which. Waiting: ${this.items.map((i, n) => `${n + 1}. ${i.who.join(", ")} '${i.title ?? i.text.slice(0, 40)}'`).join(" / ") || "none"}` };
        const key = found[0].key!;
        if (a === "skip" || a === "no") { this.remove(key, "main"); return L("그 보고를 읽지 않고 대기에서 뺐어.", "That report was taken off the list, unread."); }
        if (a === "yes" || a === "now" || a === "tell") { this.pickAs(key, this.modeOf(found[0], a)); return L("고른 보고를 읽어.", "Reading the report you picked."); }
        this.snooze(); return L("보고는 상자에 남겨 뒀어.", "The report stays in the box.");
      }
      if (a === "skip") return this.skip("main", heard) ? L("보고를 읽지 않고 대기에서 뺐어.", "The report was taken off the list, unread.") : false;
      if (a === "yes" || a === "now" || a === "tell") { if (!this.items.length) return false; const i = this.items.find((x) => x.key === heard) ?? this.items[0]; this.release(heard, this.modeOf(i, a)); return L("다음 보고를 읽어.", "Reading the next report."); }
      this.snooze(); return L("보고는 상자에 남겨 뒀어.", "The report stays in the box.");
    });
    // a report's own question (D46): only the main can act on it, by what the user said
    floor.own("report", (a) => a === "yes" || a === "now"
      ? "That question is not one left in a role's box (it is from before the restart, or already closed). Carry on yourself according to the user's answer: SendMessage that role or assign the work anew."
      : "That question is closed. Don't continue that work.");
    if (!d.file) return;
    try {
      const now = d.now?.() ?? Date.now();
      const l = JSON.parse(readFileSync(d.file, "utf8"));
      this.items = (Array.isArray(l) ? l : []).filter((i: any) => i && typeof i.text === "string" && now - Number(i.at) <= KEEP_MS)
        // after a restart nobody is waiting for it any more. One kept without the mark is from before D38: taken as asked
        // (a change that waited for a restart is applied by now)
        .map((i: InboxItem) => ({ ...i, key: i.key ?? newKey(), asked: i.asked !== false, answer: false, consented: false, ...(i.show ? { show: { ...i.show, pending: false } } : {}) }));
    } catch {}
    if (this.items.length) { this.boxDown = true; this.d.log?.(`  (carried over ${this.items.length} finished-work report(s) not heard last time)`); this.show(); }
  }

  /** Reports kept from before a restart are not asked about until the box is up (restarted()). Once the
   *  question was asked while Aide was still starting, before its voice was ready (macOS voice), and again once the box
   *  came up (Supertonic): the user heard it twice, in two voices. */
  private boxDown = false;

  /** The box came back (Aide or its box app restarted): what was never asked about is asked about now; the rest only shows. */
  restarted() {
    this.boxDown = false;
    if (!this.items.length) return;
    this.asked = false; this.later = false;
    this.show();
  }

  private ko() { return this.d.ko ? this.d.ko() : true; }

  /** may a report that nobody asked for start now? */
  private quiet() { return !this.d.floorBusy() && !floor.open() && !this.d.answerPending?.(); }

  /** A report from the main.
   *  answer: it is what the user asked for (said without asking, ahead of the others).
   *  wait: kept even when quiet.
   *  show: something to see. Unless the user already asked to see it (consented), it is asked about even when quiet. */
  arrive(text: string, who: string[] = [], o: { title?: string; answer?: boolean; wait?: boolean; task?: string; follows?: string; show?: Show; consented?: boolean } = {}) {
    const t = String(text ?? "").trim();
    if (!t) return;
    // only a checked script is something to see (a failed one is told like any report, src/show.ts reportKind)
    const ready = reportKind(o.show) === "ready";
    const consented = !!(ready && o.consented);
    // would change the screen: the user says yes first. Not with the setting "Tour right away" (show.auto, src/settings.ts)
    const unasked = ready && !consented && !o.show!.auto;
    const item: InboxItem = { key: newKey(), asked: false, text: t, who: [...new Set(who.filter(Boolean))], at: Date.now(), ...(o.title ? { title: o.title } : {}), ...((o.answer || consented) && !o.wait && !unasked ? { answer: true } : {}), ...(o.task ? { task: o.task } : {}), ...(o.follows ? { follows: o.follows } : {}), ...(o.show ? { show: o.show } : {}), ...(consented ? { consented: true } : {}) };
    this.supersede(item);
    if (item.follows && item.follows !== item.task) this.d.followed?.(item.follows, item.task);
    // what waited while a question about the line was already said (and left) is not brought up again with the new one
    if (this.asked && floor.current()?.kind !== "inbox") this.seen();
    if (item.answer) {
      if (!this.d.floorBusy() && !floor.open()) { this.deliver(item); return; }
      this.items.splice(this.items.filter((i) => i.answer).length, 0, item);
      this.d.log?.(`  (put the answer to something asked at the front of the queue: ${this.items.length} item(s))`);
    } else {
      if (!o.wait && !unasked && !this.items.length && this.quiet()) { this.deliver(item); return; }
      this.items.push(item);
      this.d.log?.(`  (put a finished-work report in the queue: ${this.items.length} item(s))`);
    }
    // something new: asked about again, but not over the inbox's question that is still out loud
    if (floor.current()?.kind !== "inbox") { this.asked = false; this.later = false; }
    this.show();
  }

  /** A newer report of the same work (the same task id: the role was called again) or of a work started from its box or
   *  report (follows) says what the waiting ones said, knowing them. 2026-12-09: the PM's "Shall I hand step 1 to the Coder?" and, after
   *  the user's question, a second report that overturned it both waited unheard. The earlier ones are not read, and their
   *  question is closed (a yes to it would have run what was overturned); they stay in the record as "replaced". No model. */
  private supersede(item: InboxItem) {
    const out = this.items.filter((i) => i !== item && !!i.task && (i.task === item.task || i.task === item.follows));
    if (!out.length) return;
    this.take(out);
    for (const i of out) this.record(i, "replaced", L("더 새 보고로 바뀜", "replaced by a newer report"));
    item.replaces = out.length + (item.replaces ?? 0);
    // its question closes only when the same role said the newer report (it overturned its own proposal). Another role's
    // work started from it is not an answer to it: the question stays in its box (D85; 12-09 a Designer's mock-up closed the
    // PM's "… shall I hand it to the Coder?" and its other steps went to no one)
    const same = (i: InboxItem) => i.who.length > 0 && i.who.every((w) => item.who.includes(w));
    for (const t of new Set(out.filter(same).map((i) => i.task!))) if (t !== item.task) this.d.replaced?.(t);
    this.d.log?.(`  (removed ${out.length} earlier report(s), replaced by a newer one, from the queue)`);
  }

  /** A report cut off by the user's talking: back to the front, not started again unasked. */
  putBack(text: string) {
    const t = String(text ?? "").trim();
    if (!t) return;
    const c = this.current;
    floor.unheard("report"); // cut before its question was heard
    this.items.unshift({ key: newKey(), asked: !!c?.asked, text: t, who: c?.who ?? [], title: c?.title, task: c?.task, ...(c?.show ? { show: c.show } : {}), at: Date.now() });
    this.asked = false; this.later = false; this.followUp = false;
    this.show();
  }

  /** the box was last told that an answer is awaited */
  private shownWaiting = false;
  /** someone else's question is out loud (Aide's own, a role's, a report's): the reports wait behind it */
  private waitingAnswer() { const q = floor.current(); return !!q && q.kind !== "inbox"; }

  /** Every few hundred ms: say a waited-for answer, or ask about a report not asked about yet, once nothing else is going on. */
  tick() {
    if (this.items.length && this.waitingAnswer() !== this.shownWaiting) this.show();
    if (!this.items.length) { if (this.followUp && !this.d.floorBusy()) this.followUp = false; return; }
    if (this.boxDown || this.d.floorBusy() || floor.open()) return;
    if (this.items[0].answer) { this.deliver(this.items.shift()!); this.show(); return; }
    if (this.asked || this.d.answerPending?.()) return;
    const fresh = this.items.filter((i) => !i.asked);
    if (!fresh.length) return;
    const i = fresh[0];
    // "Show right away" (show.auto): alone in the line, it is played without a question once the floor is free
    if (isReady(i) && i.show?.auto && this.items.length === 1 && !this.followUp) { this.items = []; this.show(); this.deliver({ ...i, asked: true }); return; }
    this.asked = true; i.asked = true;
    // the number said is the number in the box (once the box listed 4, two of them asked about before, and
    // the question said "There are 2 finished tasks" — the not-asked count)
    const q = this.question(i, this.items.length);
    this.show();
    floor.asked({ id: "inbox", kind: "inbox", text: q, by: INBOX_BY, who: i.who[0], data: { key: i.key, ...(i.show?.choice ? { choice: true } : {}) } });
    this.d.speak(q, INBOX_BY);
  }

  /** The key of the report the question out loud is about. */
  private heardKey(): string | undefined { const q = floor.current(); return q?.kind === "inbox" ? q.data?.key : undefined; }

  /** Taken out of the line: a question out loud about one of them is over. */
  private take(out: InboxItem[]) {
    const heard = this.heardKey();
    this.items = this.items.filter((i) => !out.includes(i));
    if (!this.items.length || out.some((i) => i.key === heard)) { this.asked = false; floor.answered("inbox"); }
    if (!this.items.length) this.later = false;
  }

  /** The question of this role was answered in its box: its waiting report is not asked about any more. */
  drop(task: string) {
    const out = this.items.filter((i) => i.task === task);
    if (!out.length) return;
    this.take(out);
    this.show();
  }

  /** The user closed this work's box ("I won't"): its report leaves the line unread and unapproved, kept in the record. */
  close(id: string): number {
    const out = this.items.filter((i) => (i.task || `unheard:${i.at}`) === id);
    if (!out.length) return 0;
    this.take(out);
    for (const i of out) this.record(i, "skipped", L("상자를 닫음", "box closed"));
    this.show();
    return out.length;
  }

  /** the question about report `i`, with `n` reports waiting in the box (asked about before or not) */
  question(i: InboxItem, n: number): string {
    const who = i.who.join(", ");
    if (!this.ko()) {
      const title = enOnly(i.title ?? "", ""); // a title stored in Korean is left out, never said (src/en-guard.mjs)
      const name = `${who || "A role"}${title ? ` (${title})` : ""}`;
      const see = isReady(i) ? "see" : "hear";
      if (i.task && this.heardTasks.has(i.task)) return this.followUp ? `Next, more from ${name}. Want to ${see} it too?` : `More from ${name}${n > 1 ? ` (${n} reports waiting)` : ""}. Want to ${see} it now?`;
      return this.followUp ? `Next, ${name}. Want to ${see} it too?` : `${name} finished${n > 1 ? ` (${n} reports waiting)` : ""}. Want to ${see} it now?`;
    }
    const name = i.title ? `${who ? `${who}의 ` : ""}'${i.title}' 일` : `${who || "맡긴"} 일`;
    // that work's report was heard before: this one is a new report of it, not the work ending again
    const again = !!i.task && this.heardTasks.has(i.task);
    // something visible changed: how to see it is the question itself, so one answer is enough
    if (isReady(i) && i.show?.choice) {
      const lead = this.followUp ? `다음, ${name}${again ? "의 새 보고" : ""}예요.` : n > 1 ? `끝난 일이 ${n}개 있어요. 먼저 ${name}${again ? "의 새 보고" : ""}예요.` : again ? `${name}에 새 보고가 왔어요.` : `${name}이 끝났어요.`;
      return `${lead} ${choiceQuestion(i.show.pending, !!i.show.script)}`;
    }
    // something to see: the yes also brings the page up, so the question says so
    const hear = isReady(i) ? "화면에서 보면서 " : "";
    if (this.followUp) return again ? `다음, ${name}의 새 보고도 ${hear}들을래요?` : `다음, ${name}도 ${hear}들을래요?`;
    if (again) return n > 1 ? `끝난 일이 ${n}개 있어요. 먼저 ${name}의 새 보고부터 ${hear}들으실래요?` : `${name}에 새 보고가 왔어요. 지금 ${hear || ""}들으실래요?`;
    return n > 1 ? `끝난 일이 ${n}개 있어요. 먼저 ${name}부터 ${hear}들으실래요?` : `${name}이 끝났어요. 지금 ${hear || "보고 "}들으실래요?`;
  }

  roles(): string[] { return [...new Set(this.items.flatMap((i) => i.who))]; }

  /** The role boxes whose report is not heard yet (2026-12-07, the user asked for this). id: the role's task id, else one made from the time (a report kept from before task ids). who: "Pack Role". */
  waiting(): { id: string; who: string; title: string }[] {
    return this.items.map((i) => ({ id: i.task || `unheard:${i.at}`, who: i.who[0] ?? "", title: i.title ?? "" }));
  }

  /** What that box's "Listen now · Skip" press: the row of its waiting report, and whether its tour is ready. */
  hearOf(id: string): { key: string; tour: boolean } | undefined {
    const i = this.items.find((x) => (x.task || `unheard:${x.at}`) === id);
    return i ? { key: i.key!, tour: isReady(i) } : undefined;
  }

  /** The waiting reports these words name: a row number, a task id, or words found in "who title" ("designer", "map"). */
  find(which: string): InboxItem[] {
    let w = String(which ?? "").trim().toLowerCase();
    if (/^\d+$/.test(w)) return this.items.slice(Number(w) - 1, Number(w)).filter(() => Number(w) >= 1);
    const exact = this.items.filter((i) => i.key === which || i.task === which);
    if (exact.length) return exact;
    for (const [re, name] of SAID) w = w.replace(re, name);
    const words = w.split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return this.items.filter((i) => { const s = `${i.who.join(" ")} ${i.title ?? ""}`.toLowerCase(); return words.every((x) => s.includes(x)); });
  }

  /** A press in Aide's box: a row's "inbox:now:<key>" / "inbox:skip:<key>" (or, from a box not rebuilt yet, without a key). */
  press(id: string): boolean {
    // presses were not in the log (once a report was read right after an "already done" reply and the log could not
    // tell whether "Listen now" had been pressed)
    this.d.log?.(`  (inbox button: ${id} · ${this.items.length} waiting)`);
    // show · tell: the two buttons of a row whose tour is ready; now: "Listen now" of any other row (and of a box not rebuilt)
    const m = /^inbox:(now|show|tell|later|skip)(?::(.+))?$/.exec(id);
    if (!m) return false;
    const [, what, key] = m;
    if (key) return what === "skip" ? !!this.remove(key, L("넘기기 버튼", "Skip button")) : what === "later" ? false : this.pick(key, what);
    const heard = this.heardKey();
    floor.answered("inbox"); // a press answers the inbox's question
    if (what === "now" || what === "show" || what === "tell") {
      if (!this.items.length) return false;
      const i = this.items.find((x) => x.key === heard) ?? this.items[0];
      this.release(i.key, this.modeOf(i, what)); return true;
    }
    if (what === "later") { this.snooze(); return true; }
    return !!this.skip(L("넘기기 버튼", "Skip button"), heard);
  }

  /** The user took this one from the list (its row's button: "now", "show", "tell"): it is said or shown now, and the
   *  others are left in the list without being asked about. */
  pick(key: string, label = "now"): boolean {
    const i = this.items.find((x) => x.key === key);
    if (!i) return false;
    return this.pickAs(key, this.modeOf(i, label));
  }

  /** How a waiting report is taken: the one judgement (src/show.ts viewMode) for a row's buttons, the question's bare yes
   *  and the main's question tool. A report that is not "ready" is told, whatever came in. */
  private modeOf(i: InboxItem, a: string): "show" | "tell" {
    const way: Way = a === "yes" ? { by: "yes" } : { by: "button", label: a };
    return viewMode(reportKind(i.show), way) === "show" ? "show" : "tell";
  }

  /** how: for "tour or spoken explanation" reports */
  private pickAs(key: string, how: "show" | "tell"): boolean {
    const i = this.items.find((x) => x.key === key);
    if (!i) return false;
    floor.answered("inbox");
    this.items = this.items.filter((x) => x !== i);
    this.seen(); this.later = false; this.asked = false;
    this.show();
    this.deliver({ ...i, asked: true }, true, how);
    this.followUp = false;
    return true;
  }

  /** "Skip" on one row: out of the line unread, kept in the record. Nothing is asked next. */
  remove(key: string, why: string): InboxItem | null {
    const i = this.items.find((x) => x.key === key);
    if (!i) return null;
    this.take([i]);
    this.record(i, "skipped", why);
    this.seen(); this.followUp = false;
    this.show();
    return i;
  }

  /** Say one waiting report (the one asked about, else the first), only that one. */
  release(key?: string, how: "show" | "tell" = "show") {
    const i = this.items.find((x) => x.key === key) ?? this.items[0];
    this.items = this.items.filter((x) => x !== i);
    this.asked = false; this.later = false;
    this.show();
    if (i) this.deliver({ ...i, asked: true }, true, how);
  }

  /** Reports kept from before a restart, as things stand now (2026-12-09, the user asked for this): one answered by a later work or whose restart question is past leaves; one
   *  that waited for a restart says it happened; of reports of one chain of work only the newest stays. Returns how many left. */
  refresh(): number {
    let out = 0;
    for (const i of [...this.items]) {
      const h = this.heardAlready(i);
      if (h) { this.take([i]); this.record(i, "settled", h); out++; continue; }
      if (!this.d.settle) continue;
      const r = this.d.settle(i);
      if (r.text === null) { this.take([i]); this.record(i, "settled", r.why ?? ""); out++; }
      else if (r.text !== i.text) i.text = r.text;
    }
    if (this.d.parentOf) {
      const { replaced } = chains(this.items, this.d.parentOf);
      for (const [i, by] of replaced) { this.take([i]); this.record(i, "replaced", L("같은 일 갈래의 더 새 보고", "a newer report of the same work")); by.replaces = (by.replaces ?? 0) + 1 + (i.replaces ?? 0); out++; }
    }
    if (out) this.d.log?.(`  (removed from the queue: ${out} reports already handled or superseded by a newer report of the same work)`);
    this.show();
    return out;
  }

  /** The report asked about is not wanted (the main's `question` tool): out of the line unread, kept in the record. The
   *  next one not asked about yet is asked as "Next, …" once quiet. */
  skip(why: string, key?: string): InboxItem | null {
    const i = this.items.find((x) => x.key === key) ?? this.items[0];
    if (!i) return null;
    this.items = this.items.filter((x) => x !== i);
    this.record(i, "skipped", why);
    this.asked = false; this.later = false; this.followUp = this.items.length > 0;
    this.show();
    return i;
  }

  /** Code saw that this role's work is over (its application was sent): its waiting report leaves the line. */
  settled(task: string, why: string): number {
    const out = this.items.filter((i) => i.task === task);
    if (!out.length) return 0;
    this.take(out);
    for (const i of out) this.record(i, "settled", why);
    this.d.log?.(`  (removed from the queue because the work is finished: ${out.length} reports: ${why})`);
    this.show();
    return out.length;
  }

  private record(i: InboxItem, how: "skipped" | "settled" | "replaced", why: string) {
    emit({ type: "inbox_skip", how, why, task: i.task, who: i.who, title: i.title, text: i.text } as any);
  }

  /** the user saw the list and left these: not asked about again */
  private seen() { for (const i of this.items) i.asked = true; }

  snooze() { this.later = true; this.followUp = false; this.seen(); this.show(); }

  /** Was this waiting report already said aloud after it came (2026-12-09: the user asked that what the main already told
   *  or handled does not wait to be read again)? Its own "spoken" line (a report of the same work said in full) or Aide's
   *  words that hold most of it (the main retold it in its own turn). Code only, by shared letter pairs like pickEnded. */
  private heardAlready(i: InboxItem): string | null {
    const t = i.text.trim();
    if (grams(t).size < 8) return null;
    let ev: { type: string; at: number; text?: string; by?: string; task?: string }[] = [];
    try { ev = this.d.events ? this.d.events() : (live.events as any[]); } catch {}
    for (let n = ev.length - 1; n >= 0; n--) {
      const e = ev[n];
      if (!(e.at > i.at)) break;
      // "say" by a role or by the report on arrival is not speech; the main's own answer (no by) and "spoken" are
      const said = e.type === "spoken" ? e.by !== INBOX_BY : e.type === "say" && !e.by;
      if (!said || !e.text) continue;
      if (overlap(t, e.text) >= 0.8) return this.ko() ? "이미 말함" : "already said";
    }
    return null;
  }

  /** yes: the user just said they want it */
  private deliver(i: InboxItem, yes = false, how: "show" | "tell" = "show") {
    // the moment it is read: as things stand now, not as when it came (src/settled.ts). Once "… shall I turn it back on?"
    // was read after that restart, and the main's "… I'll turn it back on." was read after the restart it promised.
    const heard = this.heardAlready(i);
    const now = heard ? { text: null, why: heard } : this.d.settle?.(i);
    if (now && now.text === null) {
      this.record(i, "settled", now.why ?? "");
      this.d.log?.(`  (not read: just before reading, the report turned out to be already handled: ${now.why ?? ""})`);
      const name = i.title ? (this.ko() ? `'${i.title}' 보고는` : `The report '${i.title}'`) : (this.ko() ? "그 보고는" : "That report");
      if (yes) this.d.speak(this.ko() ? `${name} 그사이 이미 처리됐어요${now.why ? ` (${now.why})` : ""}.` : `${name} was already taken care of${now.why ? ` (${now.why})` : ""}.`, this.d.reportBy, i.task);
      this.show();
      return;
    }
    if (now && now.text !== i.text) { this.d.log?.("  (updated to the current state just before reading)"); i = { ...i, text: now.text! }; }
    this.current = i; this.followUp = true;
    this.asked = false;
    // only a checked script is shown (src/show.ts reportKind), on a yes now or given before, or by the setting "Show right away"
    const show = isReady(i) && (yes || i.consented || i.show!.auto);
    if (i.task) this.heardTasks.add(i.task);
    if (show && i.show!.choice && this.d.show) { this.d.show({ ...i, show: { ...i.show!, mode: i.consented ? "show" : how } }); return; }
    if (show && this.d.show) { this.d.show(i as InboxItem & { show: Show }); return; }
    this.d.speak(i.replaces ? `${this.ko() ? "앞서 온 보고는 이걸로 바뀌었어요." : "The earlier report was replaced by this one."} ${i.text}` : i.text, this.d.reportBy, i.task);
    // Does it end waiting for the user's answer? Judged like the main's own words (src/ask-end.ts, D60), "?" or not, and
    // recorded ("ask_end" by aide:report). Its role box holds the question when it can (role_end asks: coworker.ts say →
    // cc/main.ts listen); when nothing does, the report holds the floor itself (D46). Either way nothing else is asked or
    // read before the answer, or 60 s of quiet (floor.MAIN_HOLD_MS). Once a report ending "… shall I hand it to
    // the coder?" was followed 55 s later by the next role's report.
    const q = floor.current();
    if (i.task && q?.kind === "role" && q.id === i.task) {
      emit({ type: "ask_end", asks: true, how: "role", ms: 0, text: q.text, by: this.d.reportBy, task: i.task } as any);
      return;
    }
    void holdForAnswer(i.text, { kind: "report", id: i.task || `report:${i.key}`, who: i.who[0], by: this.d.reportBy, log: this.d.log, judge: this.d.askEnd })?.catch(() => {});
  }

  private show() {
    if (this.d.file) try { mkdirSync(dirname(this.d.file), { recursive: true }); writeFileSync(this.d.file, JSON.stringify(this.items)); } catch {}
    this.shownWaiting = this.waitingAnswer();
    this.d.patch(this.items.length ? { count: this.items.length, roles: this.roles(), asked: this.asked, later: this.later, ...(this.shownWaiting ? { waiting: true } : {}),
      items: this.items.map((i) => ({ id: i.key!, who: i.who.join(", "), title: i.title || i.text.split("\n")[0].slice(0, 80), ...(isReady(i) ? { tour: true } : {}) })) } : null);
  }
}
