// What code said and heard without the main: an answer to code's own question lost its context.
// The inbox asked "A few things have finished … want to hear them?" ("끝난 일이 몇 개 있어요 … 들으실래요?"), code took the first "yes" ("네") and read a
// report ending in "shall we take a look?" ("둘러볼까요?"). The main saw none of it, so the second "yes" ("네") came to it bare and it asked back about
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
    return `[What Aide said through code and the answers it got while you weren't looking, in the order they happened. What the user says this time may be the answer to the last question here]\n${l.map((x) => `- ${x}`).join("\n")}`;
  }
}
