// "A인가요, 아니면 B인가요?" (2026-12-09; a choice question used to get yes/no buttons): 에이드가 둘 중
// 하나를 고르게 물었는데 상자 버튼이 네 · 아니요로 나왔다. 꼴이 분명한 이 물음은 두 선택지의 짧은 이름이 버튼이 된다. 모델 없이
// 글자 꼴만 본다: 꼴이 분명하지 않으면 null (고르는 물음 꼴이면 src/choice.mjs를 보고 버튼 없이 직접 답하기, 아니면 네 · 아니요). 상자 앱은 이 값을 state의 picks로 받는다 (coworker.ts ui()).
const sentences = (t: string) => String(t ?? "").trim().split(/(?<=[.!?。？！])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
// 첫 선택지의 끝: "…건가요", "…할까요", "…인가요", "…나요", "…죠"
const LEFT_END = /(가요|(?<!니)까요|나요|죠|래요|세요|인가|인지|건지)$/;
const OR = /(?:아니면|혹은|또는)\s+/g;
const COMMA = /\s*[,，]\s+/;
const MAX = 14;

/** "쓸까요" → "쓰기" (받침 ㄹ을 떼고 "기"), "맡기라는 건가요" → "맡기기" */
const toGi = (stem: string) => {
  const c = stem.charCodeAt(stem.length - 1) - 0xac00;
  if (c >= 0 && c < 11172 && c % 28 === 8) return stem.slice(0, -1) + String.fromCharCode(0xac00 + c - 8) + "기";
  return stem + "기";
};
/** one side of the question → a short button name ("코더에게 맡기라는 건가요" → "코더에게 맡기기") */
export function shortName(part: string): string {
  let s = String(part ?? "").replace(/[?？.!]+$/, "").replace(/[`*"“”'‘’]/g, "").trim();
  let m: RegExpExecArray | null;
  if ((m = /^(.*?)라는\s*(?:건가요|것인가요|거예요|거에요|건지|건가)$/.exec(s))) s = toGi(m[1]);
  else if ((m = /^(.*?)(?:할까요|하실래요|드릴까요|할래요|할까)$/.exec(s))) s = m[1].replace(/\s*[을를]$/, "").replace(/(?:으로|로)$/, "").trim() || s;
  else if ((m = /^(.*\S)\s*(?:인가요|인가|이에요|예요|건가요|나요|죠|인지|건지)$/.exec(s))) s = m[1].replace(/(?:으로|로)$/, "");
  else if ((m = /^(.*[가-힣])까요$/.exec(s))) s = toGi(m[1]);
  s = s.replace(/(?:으로|로)$/, "");
  const words = s.split(/\s+/).filter(Boolean);
  const whole = words.length;
  while (words.length > 1 && words.join(" ").length > MAX) words.shift();
  // 앞을 덜어 냈으면 매달린 말로 시작하지 않는다 ("없는 실수가 …" → "실수가 …")
  while (words.length < whole && words.length > 1 && /^(수|없는|있는)$/.test(words[0])) words.shift();
  // 길면 "…를" 앞은 덜어낸다 ("첫 단계를 코더에게 맡기기" → "코더에게 맡기기")
  if (/기$/.test(s) && words.join(" ").length > 10) { let at = -1; words.forEach((w, i) => { if (i < words.length - 1 && /[을를]$/.test(w)) at = i; }); if (at >= 0) words.splice(0, at + 1); }
  s = words.join(" ");
  return s.length > MAX ? s.slice(0, MAX - 1) + "…" : s;
}

/** the two sides: at "아니면", else at the last comma between two questions. What leads up to the first one
 *  ("그 전에 대상을 하나 정해야 하는데, …") is not a choice. null: not two (three choices, or no pair). */
function sides(body: string): [string, string] | null {
  const ors = [...body.matchAll(OR)];
  if (ors.length > 1) return null;
  const parts = ors.length
    ? [...body.slice(0, ors[0].index).replace(/[\s,，?？]+$/, "").split(COMMA).slice(-2), body.slice(ors[0].index + ors[0][0].length).trim()]
    : body.split(COMMA).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const [before, a, b] = [parts[parts.length - 3], parts[parts.length - 2], parts[parts.length - 1]];
  // a question ending before the pair too: three choices
  if (before && LEFT_END.test(before)) return null;
  // after a lead-in, with no "아니면", the second side must ask too
  if (!ors.length && parts.length > 2 && !LEFT_END.test(b)) return null;
  return [a, b];
}

/** The question's last sentence as two choices, or null when it is not clearly "A or B". */
export function eitherOr(text: string): [string, string] | null {
  // "A로 할까요? 아니면 B로 할까요?" is one question
  const last = sentences(String(text ?? "").replace(/[?？]\s+(?=(?:아니면|혹은|또는)\s)/g, ", ")).pop() ?? "";
  if (!/[?？]\s*$/.test(last)) return null;
  const two = sides(last.replace(/[?？]\s*$/, ""));
  if (!two) return null;
  const [a, b] = two;
  if (!LEFT_END.test(a) || a.length < 4 || b.length < 2) return null;
  const [x, y] = [shortName(a), shortName(b)];
  if (!x || !y || x === y) return null;
  return [x, y];
}
