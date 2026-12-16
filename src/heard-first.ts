// 뗀 녹음 하나에 받아쓰기 결과가 둘 온다: Claude Code의 글(뗀 뒤 0.2초쯤)과 헬퍼의 macOS 파일 받아쓰기(1초에서 몇 초).
// Claude Code 글이 있으면 macOS를 기다리지 않고 바로 넘긴다. macOS 글은 Claude Code가 글을 못 줄 때의 예비다.
// 하나만 기다린다: macOS 글에 따라 바꿔 적기 결과가 달라지는 글 (replacements.ts hintMatters).
import { hintMatters } from "./replacements.js";

export type HeardEv = { audio: string; text?: string; error?: string; early?: boolean };

/** take: 받아 적은 글을 넘기는 길 (녹음마다 한 번). late: 이미 넘긴 녹음의 macOS 결과가 뒤늦게 온 것. */
export function heardFirst(take: (ev: HeardEv) => void, late: (ev: HeardEv) => void) {
  const waiting = new Set<string>(); // Claude Code 답을 기다리는 녹음
  const sent = new Set<string>();    // macOS 결과보다 먼저 넘긴 녹음
  return {
    /** 뗐다. said: Claude Code가 받아쓴 글 (못 주면 null) */
    up(audio: string, said: Promise<string | null>) {
      waiting.add(audio);
      void said.then((t) => {
        if (!waiting.delete(audio) || !t || hintMatters(t)) return;
        sent.add(audio);
        take({ audio, early: true });
      });
    },
    /** 헬퍼의 macOS 결과가 왔다 */
    mac(ev: HeardEv) {
      if (sent.delete(ev.audio)) return late(ev);
      waiting.delete(ev.audio);
      take(ev);
    },
  };
}
