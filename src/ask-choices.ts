// "Is it A, or B?" (2026-12-09; a choice question used to get yes/no buttons): Aide asked the user to pick one of
// two, but the box buttons came out as Yes · No. For this clearly shaped question, a short name for each of the two options becomes a button. No model,
// only the shape of the text is checked: if the shape is not clear, null (if it has the shape of a choice question, see src/choice.mjs: no buttons, answer directly; otherwise Yes · No). The box app receives this value as picks in state (coworker.ts ui()).
const sentences = (t: string) => String(t ?? "").trim().split(/(?<=[.!?。？！])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
// End of the first option: "…건가요", "…할까요", "…인가요", "…나요", "…죠" (Korean question endings)
const LEFT_END = /(가요|(?<!니)까요|나요|죠|래요|세요|인가|인지|건지)$/;
const OR = /(?:아니면|혹은|또는)\s+/g;
const COMMA = /\s*[,，]\s+/;
const MAX = 14;

/** "쓸까요" (shall I use it) → "쓰기" (using) (drop the final consonant ㄹ and add "기"), "맡기라는 건가요" (do you mean to hand it over) → "맡기기" (handing over) */
const toGi = (stem: string) => {
  const c = stem.charCodeAt(stem.length - 1) - 0xac00;
  if (c >= 0 && c < 11172 && c % 28 === 8) return stem.slice(0, -1) + String.fromCharCode(0xac00 + c - 8) + "기";
  return stem + "기";
};
/** one side of the question → a short button name ("코더에게 맡기라는 건가요" (do you mean to hand it to Coder) → "코더에게 맡기기" (hand to Coder)) */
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
  // If the front was cut off, do not start with a dangling word ("없는 실수가 …" → "실수가 …", dropping the leftover "없는" before "실수가" (mistake))
  while (words.length < whole && words.length > 1 && /^(수|없는|있는)$/.test(words[0])) words.shift();
  // If long, cut what comes before "…를" (the object particle) ("첫 단계를 코더에게 맡기기" (hand the first step to Coder) → "코더에게 맡기기" (hand to Coder))
  if (/기$/.test(s) && words.join(" ").length > 10) { let at = -1; words.forEach((w, i) => { if (i < words.length - 1 && /[을를]$/.test(w)) at = i; }); if (at >= 0) words.splice(0, at + 1); }
  s = words.join(" ");
  return s.length > MAX ? s.slice(0, MAX - 1) + "…" : s;
}

/** the two sides: at "아니면" (or), else at the last comma between two questions. What leads up to the first one
 *  ("그 전에 대상을 하나 정해야 하는데, …", meaning "Before that, one target has to be chosen, …") is not a choice. null: not two (three choices, or no pair). */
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
  // after a lead-in, with no "아니면" (or), the second side must ask too
  if (!ors.length && parts.length > 2 && !LEFT_END.test(b)) return null;
  return [a, b];
}

/** The question's last sentence as two choices, or null when it is not clearly "A or B". */
export function eitherOr(text: string): [string, string] | null {
  // "Shall we do A? Or shall we do B?" is one question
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
