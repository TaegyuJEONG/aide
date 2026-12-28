// Shortcuts (2026-12-04). Words that code routes without the model (a skill, "should I apply?", "let's apply") are marked in the box with
// "not this". Pressing it, or saying it right after, stops the shortcut and sends the same words to the main again with no
// shortcut and a note, so the main decides what they meant.
export type Shortcut = { route: string; text: string; label: string; at: number };
export type RedoOpts = { plain: true; note: string };

const SKILL_KO: Record<string, string> = { music: "음악", record: "녹화", replay: "다시 하기", today: "오늘 할 일", start: "시작", confirm: "확인", deploy: "배포", "email-reply": "메일 답장" };
export const skillLabel = (name: string, ko: boolean, saved?: string) =>
  `${name === "new-card" ? "New card skill" : ko ? `${SKILL_KO[name] ?? name} 스킬` : `${name} skill`}${saved ? `: ${saved}` : ""}`;

/** The job shortcuts, the whole sentence only (D55, D100): "지원할까?" / "Should I apply?" judges the posting on screen,
 *  "지원하자" / "Let's apply" fills it (src/brain.ts). Moved here from brain.ts so the matcher test can check them. */
export const APPLY_JUDGE = /^(이거|이 공고|여기|저거|그럼 이거)?\s*(지원\s*(할까|해\s*볼까|하는\s*게\s*좋을까|각이야)|지원할지\s*판단해\s*줘)\s*[?.!]*$|^should i apply( to| for)?( this| this one| this job| it| here)?\s*[?.!]*$/i;
export const APPLY_GO = /^(그럼\s*)?(이거|이\s*공고|여기)?\s*지원(하자|해\s*줘|해\s*보자|할게|서\s*(채워|써)\s*줘?)\s*[.!]*$|^(okay,?\s*|ok,?\s*)?(let'?s\s*)?apply( to this| for this| to it)?\s*[.!]*$/i;

/** "이건 아니야" (not this), 그게 아닌데 (that's not it), "not this": said right after a shortcut, it undoes it */
export const NOT_THIS = /^(아+[,. ]*)?(이건|이거는?|그건|그거는?|그거|이거)\s*(아니(야|에요|잖아|라고|지|거든|었어|예요)?|아닌데(요)?|틀렸어|잘못\s?(갔어|됐어))[.!요 ]*$|^(not this( one)?|wrong (one|shortcut)|that'?s not it)[.! ]*$/i;

export class Shortcuts {
  current: Shortcut | null = null;
  constructor(private d: {
    patch: (v: { route: string; label: string; at: number } | null) => void; // the box
    stop: () => void; // stop what the shortcut started (speech, the judging, a skill)
    idle: () => Promise<void>; // until the stopped work is gone
    redo: (text: string, o: RedoOpts) => void; // the same words to the main, with no shortcut
    chip: (c: { id: string; text: string; icon: string; details: string[] }) => void; // shown on the redo's turn
    ko: () => boolean;
    log?: (l: string) => void;
  }) {}

  mark(x: Omit<Shortcut, "at"> | null) {
    this.current = x ? { ...x, at: Date.now() } : null;
    this.d.patch(this.current ? { route: this.current.route, label: this.current.label, at: this.current.at } : null);
  }

  /** from a bus event: {type:"shortcut", route, text, label} or {type:"shortcut", off:true} */
  onEvent(e: any) { this.mark(e.off ? null : { route: String(e.route), text: String(e.text ?? ""), label: String(e.label ?? "") }); }

  /** new words: true when they are the undo of the last shortcut (and it was undone); otherwise the mark goes */
  async heard(text: string): Promise<boolean> {
    if (this.current && NOT_THIS.test(text.trim()) && (await this.undo())) return true;
    if (this.current) this.mark(null);
    return false;
  }

  async undo(): Promise<boolean> {
    const x = this.current;
    if (!x || Date.now() - x.at > 10 * 60_000) return false;
    this.mark(null);
    this.d.log?.(`(shortcut undone: "${x.text}" → the main agent decides again)`);
    const ko = this.d.ko();
    this.d.chip({ id: `undo-${x.at}`, text: ko ? "단축어 취소 · 다시 생각해요" : "Shortcut undone · thinking again", icon: "sf:arrow.uturn.backward", details: [x.label] });
    this.d.stop();
    await this.d.idle();
    const where = x.label.replace(/^[^·]*·\s*/, "");
    this.d.redo(x.text, { plain: true, note: `[Shortcut undone] The user just said that these words ("${x.text}") were not meant to go to the shortcut (${where}). Ignore what that shortcut said, and work out the meaning of these words again without the shortcut. If there is more than one possible meaning, ask back briefly.` });
    return true;
  }
}
