// 에이드가 사용자에게 묻는 말에는 항상 답 버튼이 붙는다 (2026-12-09, 이유: 물음에 답 버튼이 필요하다). 그날 읽은 보고가 "… 지금 다시 켤까요? 재시작 때 탭 이어가기와
// 답 버튼 고침도 같이 적용돼요."로 끝났고, 상자 앱은 글이 "?"로 끝나는지만 봐서 버튼이 없었다. 물음 판정이 세 곳(상자 앱,
// 열린 물음, 역할 보고)에 따로 있던 것을 여기 하나로 모은다: 물음 문장 찾기, 그 물음의 버튼. 모델 없음.
//   시험: npx tsx scripts/test-ask-buttons.mts
import { eitherOr } from "./ask-choices.js";
import { isChoice } from "./choice.mjs";
import { applyLabel, isApplyChoice, isChoiceQuestion, showLabel, tellLabel } from "./show.js";

/** 따옴표 안의 말은 전하는 것이지 묻는 것이 아니다. 길이는 그대로 둔다 (자리로 원문을 다시 자른다) */
const mask = (t: string) => t.replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|「[^」\n]*」/g, (m) => "”".repeat(m.length));

/** 문장들. raw: 원문, bare: 따옴표 안을 가린 것 */
function split(text: string): { raw: string; bare: string }[] {
  const t = String(text ?? ""), m = mask(t);
  const out: { raw: string; bare: string }[] = [];
  let from = 0;
  const push = (to: number) => {
    const raw = t.slice(from, to).trim(), prev = out[out.length - 1];
    if (!raw) return;
    // "A로 할까요? 아니면 B로 할까요?" is one question
    if (prev && /^(아니면|혹은|또는)\s/.test(raw) && /[?？]\s*$/.test(prev.bare)) { prev.raw += ` ${raw}`; prev.bare += ` ${m.slice(from, to).trim()}`; }
    else out.push({ raw, bare: m.slice(from, to).trim() });
  };
  for (const x of m.matchAll(/(?<=[.!?？。])\s+|\n+/g)) { push(x.index); from = x.index + x[0].length; }
  push(t.length);
  return out;
}
export const lastSentence = (t: string) => split(t).pop()?.raw ?? "";

const WH = "(왜|뭐|뭔|뭘|무엇|무슨|어디|언제|누가|누구|어떻게|어떤|어느|몇|얼마)";
// "어디에 들어갔는지 확인할까요?"는 네 · 아니요, "몇 개도"·"뭐 하나 더"는 묻는 낱말이 아니다
const INDIRECT = new RegExp(`${WH}[^,?？]*?(는지|은지|인지|을지|던지|든지|든)(?=[\\s,?？.]|$)`, "g");
const OPEN = new RegExp(`(^|[\\s(,])(?!몇\\s?(개|가지|건)(도|만)|뭐\\s?(좀|하나))${WH}`);
/** 네 · 아니요로 답할 수 없는 물음 */
export const isOpen = (q: string) => OPEN.test(mask(String(q ?? "")).replace(INDIRECT, " ")) || /\b(which|what|how|where|when|who)\b/i.test(q);

const isMarked = (bare: string) => /[?？]\s*$/.test(bare);
const DECIDE = /(까요|래요|겠어요|나요|죠)\s*[?？]\s*$/;

/** 답을 기다리는 "?" 문장. 마지막 문장이 아니어도, 뒤에 덧붙인 말이 두 문장까지이고 스스로 답한 것이 아니면 그 물음이다
 *  ("다시 켤까요? 재시작 때 … 적용돼요.", "다시 켤까요? Coder에게 맡겼어요."). 없으면 "". */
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

// "?" 없이 답을 기다리는 말끝 (제안과 부탁). 2026-12-09의 지난 대답 333개에서 본 것
const OFFER = /(원하시면|괜찮으시면|좋으시면|필요하시면|하시면|주시면)[^.?]*(게요|드릴게요)|(으|하)?신\s*(다음|뒤|후)에[^.?]*게요|(알려|말씀해|정해|골라|선택해)\s?주(세요|셔야|시겠어요)|(할까요|볼까요|드릴까요|하실래요|들으실래요|을까요)[.!]?\s*$/;
// "…면 말씀해 주세요" (나중에), "필요한 거 말씀해 주세요" (열어 두는 인사), "…되니까요" (이유): 지금 답할 것이 없다
const NOT = /(?<!아니)면\s[^?]*(말해|말씀해|알려)\s?주세요|^(필요한|더)\s|니까요[.!]?\s*$/;
export function requestAtEnd(text: string): boolean {
  const l = lastSentence(text);
  return OFFER.test(l) && !NOT.test(l);
}

/** 이 물음의 버튼 이름들. 빈 배열: 고를 것이 없는 열린 물음이라 "직접 답하기" 칸만 */
export function answersFor(question: string, ko = true): string[] {
  const q = String(question ?? "").trim();
  // 코드의 "둘러보기 or 말로 설명" (src/show.ts choiceQuestion)
  if (isChoiceQuestion(q)) return [isApplyChoice(q) ? applyLabel() : showLabel(), tellLabel()];
  const pair = eitherOr(q);
  if (pair) return pair;
  if (/(주세요|셔야 해요|시겠어요|바랍니다)[.!]?\s*$/.test(q) || isOpen(q) || isChoice(q)) return [];
  return ko ? ["네", "아니요"] : ["Yes", "No"];
}

export type Buttons = { asks: boolean; picks: string[] };
/** 상자의 글에 붙는 버튼. held: 지금 답을 기다리는 물음 (src/floor.ts current()): "?"도 말끝 꼴도 없는데 작은 모델이 물음으로
 *  판정한 말 (src/ask-end.ts)에도 버튼이 붙는다. 판정 중인 것(provisional)은 치지 않는다. */
export function boxButtons(reply: string, held?: { text: string; stale?: boolean; provisional?: boolean } | null, ko = true): Buttons {
  const plain = (t: string) => String(t ?? "").replace(/[*_`#]/g, "");
  const q = questionSentence(reply) || (requestAtEnd(reply) ? lastSentence(reply) : "")
    || (held && !held.stale && !held.provisional && plain(reply).includes(plain(held.text)) ? held.text : "");
  return q ? { asks: true, picks: answersFor(q, ko) } : { asks: false, picks: [] };
}

/** 한 차례에 여러 번 말해 마지막 말이 앞의 물음을 덮으면 (다시 켜기 물음 뒤의 "Coder에게 맡겼어요.") 전체를 남긴다 */
export const keepQuestion = (all: string, last: string) => (!questionSentence(last) && questionSentence(all) ? all : last);
