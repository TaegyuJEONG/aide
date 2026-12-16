// What code said and heard without the main: an answer to code's own question lost its context.
// The inbox asked "끝난 일이 몇 개 있어요 … 들으실래요?", code took the first "네" and read a
// report ending in "둘러볼까요?". The main saw none of it, so the second "네" came to it bare and it asked back about
// something else. Now what code says aloud (inbox and resume questions, reports the inbox reads) and the answers code takes
// are kept here and given to the main with the next words it gets (coworker.ts handleTurn → brain.turn note).

const MAX_LINES = 8;
const MAX_LINE = 400;

export class CodeTalk {
  private lines: string[] = [];

  /** something code said, or an answer code took */
  note(line: string) {
    const l = String(line ?? "").replace(/\s*\n\s*/g, " ").trim();
    if (!l) return;
    this.lines.push(l.length > MAX_LINE ? l.slice(0, MAX_LINE - 1) + "…" : l);
    this.lines = this.lines.slice(-MAX_LINES);
  }

  /** the note for the main's next turn (given once, then empty) */
  take(): string | undefined {
    if (!this.lines.length) return undefined;
    const l = this.lines;
    this.lines = [];
    return `[네가 못 본 사이에 에이드가 코드로 한 말과 받은 대답, 일어난 차례대로. 사용자의 이번 말은 이 마지막 물음의 대답일 수 있어]\n${l.map((x) => `- ${x}`).join("\n")}`;
  }
}
