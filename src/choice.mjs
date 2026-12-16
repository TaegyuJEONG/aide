// "둘 중에 고르라는 물음인가"의 글자 판정. 두 선택지의 이름을 못 뽑아도 이 물음에 네 · 아니요를 붙이지 않는다
// (2026-12-11, 두 선택지를 물었는데 네 · 아니요가 나왔다). src/ask-buttons.ts, src/asks.ts, src/cc/workboard.mjs가 같이 쓴다.
const END = "(?:까요|까|가요|나요|죠|래요|세요|인가|인지|건지)";
// "A인가요, 아니면 B…", "A로 할까요? 아니면 B…", "A로 할까요 또는 B…" ("파일 또는 폴더를 지울까요?"는 아니다)
const JOINED = new RegExp(`${END}\\s*[,，?？]?\\s*(?:아니면|혹은|또는)\\s`);
// "A로 할까요, B로 할까요?" ("늦었으니까요, 지금 할까요?"는 이유라 아니다)
const ASKED = "(?:(?<!니)까요|[인건는은던한운]가요|나요)";
const TWICE = new RegExp(`${ASKED}\\s*[,，]?\\s+[^?？.!]*${ASKED}\\s*[?？]?\\s*$`);

export function isChoice(question) {
  const q = String(question ?? "").replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|「[^」\n]*」/g, "“”");
  return JOINED.test(q) || TWICE.test(q);
}
