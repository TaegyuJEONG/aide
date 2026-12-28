// Anything Aide asks the user always comes with answer buttons (2026-12-09, reason: questions need answer buttons). The report read that day ended with "… Shall I restart it now? The tab resume and
// answer button fixes will also take effect on restart.", and the box app only checked whether the text ended in "?", so there were no buttons. Question detection, which lived separately in three places (box app,
// open questions, role reports), is gathered here into one: finding the question sentence and the buttons for that question. No model.
//   Test: npx tsx scripts/test-ask-buttons.mts
import { eitherOr } from "./ask-choices.js";
import { isChoice } from "./choice.mjs";
import { applyLabel, isApplyChoice, isChoiceQuestion, showLabel, tellLabel } from "./show.js";

/** Words inside quotation marks are being relayed, not asked. The length is kept the same (the original is cut again by position) */
const mask = (t: string) => t.replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|「[^」\n]*」/g, (m) => "”".repeat(m.length));

/** Sentences. raw: the original, bare: with the inside of quotation marks masked */
function split(text: string): { raw: string; bare: string }[] {
  const t = String(text ?? ""), m = mask(t);
  const out: { raw: string; bare: string }[] = [];
  let from = 0;
  const push = (to: number) => {
    const raw = t.slice(from, to).trim(), prev = out[out.length - 1];
    if (!raw) return;
    // "A로 할까요? 아니면 B로 할까요?" ("Shall we go with A? Or shall we go with B?") is one question
    if (prev && /^(아니면|혹은|또는)\s/.test(raw) && /[?？]\s*$/.test(prev.bare)) { prev.raw += ` ${raw}`; prev.bare += ` ${m.slice(from, to).trim()}`; }
    else out.push({ raw, bare: m.slice(from, to).trim() });
  };
  for (const x of m.matchAll(/(?<=[.!?？。])\s+|\n+/g)) { push(x.index); from = x.index + x[0].length; }
  push(t.length);
  return out;
}
export const lastSentence = (t: string) => split(t).pop()?.raw ?? "";

const WH = "(왜|뭐|뭔|뭘|무엇|무슨|어디|언제|누가|누구|어떻게|어떤|어느|몇|얼마)";
// "어디에 들어갔는지 확인할까요?" ("Shall I check where it went?") is yes · no; "몇 개도" ("a few too") and "뭐 하나 더" ("one more thing") are not question words
const INDIRECT = new RegExp(`${WH}[^,?？]*?(는지|은지|인지|을지|던지|든지|든)(?=[\\s,?？.]|$)`, "g");
const OPEN = new RegExp(`(^|[\\s(,])(?!몇\\s?(개|가지|건)(도|만)|뭐\\s?(좀|하나))${WH}`);
/** A question that can't be answered with yes · no */
export const isOpen = (q: string) => OPEN.test(mask(String(q ?? "")).replace(INDIRECT, " ")) || /\b(which|what|how|where|when|who)\b/i.test(q);

const isMarked = (bare: string) => /[?？]\s*$/.test(bare);
const DECIDE = /(까요|래요|겠어요|나요|죠)\s*[?？]\s*$/;

/** The "?" sentence waiting for an answer. Even if it isn't the last sentence, it is that question if what was added after it is at most two sentences and doesn't answer itself
 *  ("다시 켤까요? 재시작 때 … 적용돼요." ("Shall I restart it? … takes effect on restart."), "다시 켤까요? Coder에게 맡겼어요." ("Shall I restart it? I handed it to Coder.")). "" if there is none. */
export function questionSentence(text: string): string {
  const all = split(String(text ?? "").split("§")[0]);
  const n = all.length;
  for (let i = n - 1; i >= 0 && i >= n - 3; i--) {
    const s = all[i];
    if (!isMarked(s.bare)) continue;
    if (i === n - 1) return s.raw;
    return /^(아니|아뇨|답은|이미)/.test(all[i + 1].raw) || !DECIDE.test(s.bare) || isOpen(s.raw) ? "" : s.raw;
  }
  return "";
}

// Sentence endings that wait for an answer without "?" (offers and requests). Seen in 333 past replies on 2026-12-09
const OFFER = /(원하시면|괜찮으시면|좋으시면|필요하시면|하시면|주시면)[^.?]*(게요|드릴게요)|(으|하)?신\s*(다음|뒤|후)에[^.?]*게요|(알려|말씀해|정해|골라|선택해)\s?주(세요|셔야|시겠어요)|(할까요|볼까요|드릴까요|하실래요|들으실래요|을까요)[.!]?\s*$/;
// "…면 말씀해 주세요" ("if …, let me know": later), "필요한 거 말씀해 주세요" ("tell me what you need": an open-ended greeting), "…되니까요" ("because it becomes …": a reason): nothing to answer now
const NOT = /(?<!아니)면\s[^?]*(말해|말씀해|알려)\s?주세요|^(필요한|더)\s|니까요[.!]?\s*$/;
export function requestAtEnd(text: string): boolean {
  const l = lastSentence(text);
  return OFFER.test(l) && !NOT.test(l);
}

/** The button names for this question. Empty array: an open question with nothing to choose from, so only the "answer directly" field */
export function answersFor(question: string, ko = true): string[] {
  const q = String(question ?? "").trim();
  // The code's "둘러보기 or 말로 설명" ("look around or explain in words") (src/show.ts choiceQuestion)
  if (isChoiceQuestion(q)) return [isApplyChoice(q) ? applyLabel() : showLabel(), tellLabel()];
  const pair = eitherOr(q);
  if (pair) return pair;
  if (/(주세요|셔야 해요|시겠어요|바랍니다)[.!]?\s*$/.test(q) || isOpen(q) || isChoice(q)) return [];
  return ko ? ["네", "아니요"] : ["Yes", "No"];
}

export type Buttons = { asks: boolean; picks: string[] };
/** Buttons attached to the text in the box. held: the question currently waiting for an answer (src/floor.ts current()): speech that has neither "?" nor a matching sentence ending but that a small model
 *  judged to be a question (src/ask-end.ts) also gets buttons. Ones still being judged (provisional) don't count. */
export function boxButtons(reply: string, held?: { text: string; stale?: boolean; provisional?: boolean } | null, ko = true): Buttons {
  const plain = (t: string) => String(t ?? "").replace(/[*_`#]/g, "");
  const q = questionSentence(reply) || (requestAtEnd(reply) ? lastSentence(reply) : "")
    || (held && !held.stale && !held.provisional && plain(reply).includes(plain(held.text)) ? held.text : "");
  return q ? { asks: true, picks: answersFor(q, ko) } : { asks: false, picks: [] };
}

/** If several things are said in one turn and the last one covers the earlier question ("I handed it to Coder." after the restart question), the whole text is kept */
export const keepQuestion = (all: string, last: string) => (!questionSentence(last) && questionSentence(all) ? all : last);
