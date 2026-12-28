// Text-based check for "is this a question asking to pick one of two". Even if the names of the two options can't be extracted, don't attach Yes · No to such a question
// (2026-12-11, a question offering two options got Yes · No). Used by src/ask-buttons.ts, src/asks.ts and src/cc/workboard.mjs.
const END = "(?:까요|까|가요|나요|죠|래요|세요|인가|인지|건지)";
// "A인가요, 아니면 B…" ("is it A, or B…"), "A로 할까요? 아니면 B…" ("shall we go with A? Or B…"), "A로 할까요 또는 B…" ("shall we go with A or B…") ("파일 또는 폴더를 지울까요?", "shall I delete the file or folder?", is not one)
const JOINED = new RegExp(`${END}\\s*[,，?？]?\\s*(?:아니면|혹은|또는)\\s`);
// "A로 할까요, B로 할까요?" ("shall we go with A, or with B?") ("늦었으니까요, 지금 할까요?", "since it's late, shall we do it now?", gives a reason, so it is not one)
const ASKED = "(?:(?<!니)까요|[인건는은던한운]가요|나요)";
const TWICE = new RegExp(`${ASKED}\\s*[,，]?\\s+[^?？.!]*${ASKED}\\s*[?？]?\\s*$`);

export function isChoice(question) {
  const q = String(question ?? "").replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|「[^」\n]*」/g, "“”");
  return JOINED.test(q) || TWICE.test(q);
}
