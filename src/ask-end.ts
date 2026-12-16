// Does Aide's answer end waiting for the user's answer? (2026-12-09; rule: not judged by the question mark alone). Seen that morning: the main's answer ended on that offer with a period, so nothing held the floor
// (cc/main.ts took only "?" as a question) and the inbox asked about a report 14 s later, as soon as the voice stopped.
// In 333 of the main's own answers from the past sessions, 6 ended waiting for an answer without "?" (offers such as
// "원하시면 …할게요", "…하자고 하시면 …할게요", "…신 다음에 …할게요", requests such as "…알려 주세요").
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

export const SYSTEM = `너는 음성 비서가 사용자에게 방금 소리로 한 말의 끝을 본다. 그 말이 사용자의 대답을 기다리며 끝났는지 판정해.
asks=true: 끝이 물음이거나(물음표가 없어도), 비서가 할 일을 제안하고 사용자의 승낙을 기다리거나("원하시면 …할게요", "…하자고 하시면 …할게요"), 사용자가 고르거나 정하거나 알려 줘야 다음으로 갈 수 있을 때("…알려 주세요", "정하신 다음에 …할게요").
asks=false: 한 일을 알리거나, 맡겼다고 하거나, 의견·권고로 끝나거나, "필요하면 말씀해 주세요"처럼 열어 두는 인사이거나, 사용자가 직접 할 행동만 안내할 때("보내기는 직접 눌러 주세요").
끝의 한두 문장을 기준으로 해. 앞에 나온 물음이 끝에서 다시 묻지 않으면 false.`;
const SCHEMA = { type: "object", properties: { asks: { type: "boolean" } }, required: ["asks"], additionalProperties: false };

/** the last part of the answer the model reads (the end decides; the whole answer would only slow it) */
export const tail = (t: string, n = 400) => { const s = String(t ?? "").trim(); return s.length > n ? "…" + s.slice(-n) : s; };

/** how: "role" = the role's box holds the question its report ends on (role_end asks) */
export type Verdict = { asks: boolean; how: "mark" | "llm" | "list" | "role"; ms: number; why?: string };
/** how long the model may take before the word list decides */
export const JUDGE_MS = 12_000;

/** Tests: the old rule ("?" only), answered at once without a model */
export const markOnly = (t: string): Verdict => ({ asks: endsOnMark(t), how: "mark", ms: 0 });

export const askModel = (model = "haiku") => (x: string) => claudeJson(SYSTEM, `비서가 한 말:\n${tail(x)}`, SCHEMA, model, JUDGE_MS + 3_000).then((r) => !!r?.asks);

/** Judge one answer. `model`: injected in tests (and the bench's other models). */
export async function judgeEnd(text: string, o: { timeoutMs?: number; model?: (text: string) => Promise<boolean> } = {}): Promise<Verdict> {
  const t0 = Date.now();
  // "다시 켤까요? … 같이 적용돼요.": the question is not the last sentence, it still asks (src/ask-buttons.ts)
  if (endsOnMark(text) || questionSentence(text)) return { asks: true, how: "mark", ms: 0 };
  const ask = o.model ?? askModel();
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("시간 초과")), o.timeoutMs ?? JUDGE_MS); });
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
 *  2026-12-09: only the main's own words were judged; a report read aloud that ended "… 맡길까요?" got no hold.
 *  judge: tests give one that answers at once (not a promise), so the floor is settled before the next line. */
export function holdForAnswer(words: string, o: { log?: (l: string) => void; judge?: (text: string) => Verdict | Promise<Verdict> } & Speaker = {}): Promise<Verdict> | null {
  const text = String(words ?? "").trim();
  if (!text) return null;
  const kind = o.kind ?? "main";
  const id = o.id ?? `${kind}:${Date.now().toString(36)}-${++seq}`;
  const q = { id, kind, text: questionSentence(text) || lastSentence(text), who: o.who ?? "Aide (너)", ...(o.by ? { by: o.by } : {}), holdMs: floor.MAIN_HOLD_MS };
  const settle = (v: Verdict) => {
    emit({ type: "ask_end", asks: v.asks, how: v.how, ms: v.ms, text: q.text, ...(o.by ? { by: o.by } : {}), ...(v.why ? { why: v.why } : {}) } as any);
    if (!v.asks) floor.answered(id); else floor.confirm(id);
    if (v.asks && v.how !== "mark") o.log?.(`  (${kind === "report" ? "읽은 보고의 " : ""}말끝이 답을 기다려서 다른 물음·보고를 멈춤: ${v.how === "llm" ? "모델" : v.how === "role" ? "역할 상자의 물음" : "말끝 목록"} 판정 ${v.ms}ms)`);
    return v;
  };
  const r: Verdict | Promise<Verdict> = o.asks ? { asks: true, how: "role", ms: 0 } : (o.judge ?? judgeEnd)(text);
  if (!(r instanceof Promise)) { if (r.asks) floor.asked(q); return Promise.resolve(settle(r)); }
  floor.asked({ ...q, provisional: true });
  return r.then(settle);
}
