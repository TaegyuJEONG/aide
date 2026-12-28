// Does Aide's answer end waiting for the user's answer? (2026-12-09; rule: not judged by the question mark alone). Seen that morning: the main's answer ended on that offer with a period, so nothing held the floor
// (cc/main.ts took only "?" as a question) and the inbox asked about a report 14 s later, as soon as the voice stopped.
// In 333 of the main's own answers from the past sessions, 6 ended waiting for an answer without "?" (offers such as
// "I'll … if you like", "I'll … if you tell me to", "I'll … after you have …", requests such as "please tell me …").
//
// The judge is the smallest model (haiku), started when the turn ends: the answer is still being said while it judges,
// and the floor is held until it answers (src/floor.ts pending). A "?" at the end is taken at once without the model.
// When the model fails or is late, the word list below decides (the fallback, not the judge). Measured in
// scripts/measure-ask-end.mts.
import { claudeJson } from "./claude.js";
import { emit } from "./events.js";
import * as floor from "./floor.js";
import { lastSentence, questionSentence, requestAtEnd } from "./ask-buttons.js";

export { lastSentence };

/** ends on "?" (the main's own written words carry their marks) */
export const endsOnMark = (t: string) => /[?？]\s*$/.test(String(t ?? "").trim());

// The fallback list (the 6 offers and requests found in the past answers) is in src/ask-buttons.ts requestAtEnd.

/** the word list alone (the fallback) */
export function listAsks(text: string): boolean {
  return endsOnMark(text) || !!questionSentence(text) || requestAtEnd(text);
}

export const SYSTEM = `You look at the end of what a voice assistant has just said aloud to the user. Decide whether that speech ended waiting for the user's answer.
asks=true: the end is a question (even without a question mark), or the assistant proposes something to do and waits for the user's consent ("If you'd like, I'll …", "If you say let's …, I'll …"), or the user has to choose, decide or tell something before it can go on ("Please tell me …", "Once you've decided, I'll …").
asks=false: it reports what was done, says it handed something off, ends with an opinion or recommendation, is an open-ended courtesy such as "Let me know if you need anything", or only points out an action the user should take themselves ("Please press send yourself").
Go by the last one or two sentences. If an earlier question is not asked again at the end, it is false.`;
const SCHEMA = { type: "object", properties: { asks: { type: "boolean" } }, required: ["asks"], additionalProperties: false };

/** the last part of the answer the model reads (the end decides; the whole answer would only slow it) */
export const tail = (t: string, n = 400) => { const s = String(t ?? "").trim(); return s.length > n ? "…" + s.slice(-n) : s; };

/** how: "role" = the role's box holds the question its report ends on (role_end asks) */
export type Verdict = { asks: boolean; how: "mark" | "llm" | "list" | "role"; ms: number; why?: string };
/** how long the model may take before the word list decides */
export const JUDGE_MS = 12_000;

/** Tests: the old rule ("?" only), answered at once without a model */
export const markOnly = (t: string): Verdict => ({ asks: endsOnMark(t), how: "mark", ms: 0 });

export const askModel = (model = "haiku") => (x: string) => claudeJson(SYSTEM, `What the assistant said:\n${tail(x)}`, SCHEMA, model, JUDGE_MS + 3_000).then((r) => !!r?.asks);

/** Judge one answer. `model`: injected in tests (and the bench's other models). */
export async function judgeEnd(text: string, o: { timeoutMs?: number; model?: (text: string) => Promise<boolean> } = {}): Promise<Verdict> {
  const t0 = Date.now();
  // "Shall I restart it? … it gets applied too.": the question is not the last sentence, it still asks (src/ask-buttons.ts)
  if (endsOnMark(text) || questionSentence(text)) return { asks: true, how: "mark", ms: 0 };
  const ask = o.model ?? askModel();
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("timed out")), o.timeoutMs ?? JUDGE_MS); });
    const asks = await Promise.race([ask(text), late]);
    return { asks, how: "llm", ms: Date.now() - t0 };
  } catch (e: any) {
    return { asks: listAsks(text), how: "list", ms: Date.now() - t0, why: String(e?.message ?? e).slice(0, 120) };
  } finally { if (timer) clearTimeout(timer); }
}

let seq = 0;
/** who said the words being judged: the main (its own answer), or code reading a role's end report (src/inbox.ts) */
export type Speaker = { kind?: "main" | "report"; id?: string; who?: string; by?: string;
  /** the role's report ends on its box's question (role_end asks): it asks, no judge needed */ asks?: boolean };
/** Words were just sent to be said: they hold the floor at once (so nothing is asked over them while they are judged),
 *  and leave it when the judge says they ask nothing; a question they covered (a report's, a role's) then comes back
 *  (floor.ts provisional). When they ask, they stay until the user answers, or 60 s of quiet (floor.MAIN_HOLD_MS).
 *  Every verdict goes to the history ("ask_end", with by for a report), so the judge can be measured on real use.
 *  2026-12-09: only the main's own words were judged; a report read aloud that ended "… shall I hand it over?" got no hold.
 *  judge: tests give one that answers at once (not a promise), so the floor is settled before the next line. */
export function holdForAnswer(words: string, o: { log?: (l: string) => void; judge?: (text: string) => Verdict | Promise<Verdict> } & Speaker = {}): Promise<Verdict> | null {
  const text = String(words ?? "").trim();
  if (!text) return null;
  const kind = o.kind ?? "main";
  const id = o.id ?? `${kind}:${Date.now().toString(36)}-${++seq}`;
  const q = { id, kind, text: questionSentence(text) || lastSentence(text), who: o.who ?? "Aide (you)", ...(o.by ? { by: o.by } : {}), holdMs: floor.MAIN_HOLD_MS };
  const settle = (v: Verdict) => {
    emit({ type: "ask_end", asks: v.asks, how: v.how, ms: v.ms, text: q.text, ...(o.by ? { by: o.by } : {}), ...(v.why ? { why: v.why } : {}) } as any);
    if (!v.asks) floor.answered(id); else floor.confirm(id);
    if (v.asks && v.how !== "mark") o.log?.(`  (${kind === "report" ? "read-aloud report: " : ""}the ending waits for an answer, so other questions and reports are held: ${v.how === "llm" ? "model" : v.how === "role" ? "role box question" : "sentence-ending list"} verdict ${v.ms}ms)`);
    return v;
  };
  const r: Verdict | Promise<Verdict> = o.asks ? { asks: true, how: "role", ms: 0 } : (o.judge ?? judgeEnd)(text);
  if (!(r instanceof Promise)) { if (r.asks) floor.asked(q); return Promise.resolve(settle(r)); }
  floor.asked({ ...q, provisional: true });
  return r.then(settle);
}
