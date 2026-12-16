// 에이드 상자의 칩: 에이드가 실제로 한 일(행동), 실제로 읽은 기억, 사다리를 오른 것(모델·컴퓨터 유즈).
// 칩은 일이 실제로 도는 자리에서만 보낸다: 요약에서 만들어 보여 주는 칩은 두지 않는다 (디버깅할 수 있어야 한다).
// 같은 key로 다시 보내면 같은 칩이 바뀐다 (도는 중 → 끝남·실패). 말(음성·글)은 생각만 하고, 칩과 같은 말을 되풀이하지 않는다.
import { emit } from "./events.js";

export type ActState = "run" | "done" | "fail";
const en = () => (process.env.VS_LOCALE ?? "ko").startsWith("en");
/** 화면 글자: 한국어·영어 중 지금 언어 하나 */
export const tr = (ko: string, eng: string) => (en() ? eng : ko);

let seq = 0;
/** 행동 칩 하나. 돌려준 함수로 같은 칩을 끝냄·실패로 바꾼다. */
/** o.turn: 이 칩이 속한 말의 시각 (뒤에서 늦게 끝나는 일이 다음 말에 섞이지 않게) */
export function act(text: string, o: { icon?: string; details?: string[]; key?: string; state?: ActState; turn?: number } = {}) {
  const key = o.key ?? `a${Date.now()}-${seq++}`;
  const send = (t: string, state: ActState, details?: string[]) =>
    emit({ type: "action", id: key, text: t, icon: o.icon ?? "sf:bolt.fill", state, details: (details ?? o.details ?? []).filter(Boolean).map(String), turn: o.turn } as any);
  send(text, o.state ?? "run");
  return {
    key,
    done: (t = text, details?: string[]) => send(t, "done", details),
    fail: (t = text, details?: string[]) => send(t, "fail", details),
    update: (t: string, details?: string[]) => send(t, "run", details),
  };
}

/** 실제로 읽은 기억 칩 (파일·항목 수·쓴 부분) */
export function readMemory(title: string, details: string[] = [], link?: string) {
  emit({ type: "memory", title, text: title, details: details.filter(Boolean), link } as any);
}

/** 사다리를 오른다: 모델과 컴퓨터 유즈가 바뀐 것을 상자 위쪽 배지와 칩으로 보여 준다 */
export function ladder(o: { model: string; computerUse: boolean; why: string }) {
  emit({ type: "ladder", model: o.model, cu: o.computerUse, text: o.why } as any);
}
