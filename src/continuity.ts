// Context continuity (2026-12-04, the user asked for this). Two things, both visible and both code:
//  1. When the user starts to talk (or write) while Aide's last words were a question or proposal, the box shows what the
//     words will be taken as an answer to: "Continuing: <that question> · 3 min ago", with ✕ to start fresh instead.
//  2. Words that trail off ("I think it's…", "if we…") are not an approval: the main is told so with the words.
export type Ask = { text: string; at: number; by?: string };
export type ContinueMark = { text: string; at: number };

/** Aide's words end on a question or a proposal ("…할까요?", "…드릴까요", "…하시겠어요?": "shall I…?", "shall I … for you", "would you like to…?") */
export const IS_ASK = /[?？]\s*$|(까요|을까|ㄹ까|래요|겠어요|할래|드릴게요\?)[.!~]?\s*$/;
/** words that stop mid-sentence: a connective ending with nothing after it */
export const TRAILS = /(는데|은데|인데|던데|ㄴ데|건데|거든|지만|는데요|은데요|인데요|으면|하면|려면|니까|어서|아서|해서|하고|이고|라서)\s*[.…,~]*$/;
/** words that end on a thinking pause or a lead-in ("예를 들면은 어", "그리고 음": "for example, uh", "and, um"): the rest was never said */
export const FILLER = /(^|\s)(음+|어+|아+|그+|저+|뭐|막|이제|그러니까|그래서|그리고|근데|예를\s*들면은?|예를\s*들어)\s*[.…,~]*$/;
/** the user's words are a question: "…는데/인데" closes it (e.g. "그 파일엔 뭐가 있어", "what's in that file": once taken as cut off and asked back) */
export const ASKS = /[?？]\s*$|(^|\s)(뭐|뭔|뭘|무엇|무슨|어디|언제|왜|누가|누구|어떻게|어떤|어느|몇|얼마)/;

export const AGE_MAX = 10 * 60_000; // an older question is not what short words answer
const short = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export class Continuity {
  last: Ask | null = null;
  shown: ContinueMark | null = null;
  fresh = false;
  constructor(private d: { patch: (v: ContinueMark | null) => void; now?: () => number }) {}
  private now() { return this.d.now ? this.d.now() : Date.now(); }

  /** Aide or a role spoke: the latest words decide what a short answer means */
  said(text: string, by?: string) {
    const t = String(text ?? "").trim();
    if (!t) return;
    // the question may not be the last sentence ("Shall I fill it in? The coach advised against it before."): the last sentence that asks
    const q = t.split(/(?<=[.!?？])\s+/).filter((x) => IS_ASK.test(x.trim())).pop();
    this.last = q ? { text: q.trim(), at: this.now(), by } : null;
  }

  /** The key went down or the write box opened: show what the words would continue, if anything */
  press() {
    this.fresh = false;
    const l = this.last;
    if (!l || this.now() - l.at > AGE_MAX) { this.hide(); return; }
    this.shown = { text: short(l.text), at: l.at };
    this.d.patch(this.shown);
  }

  /** ✕ on the chip: the next words start fresh */
  dismiss() { this.fresh = true; this.hide(); }

  private hide() { if (this.shown) { this.shown = null; this.d.patch(null); } }

  /** The words arrived. Returns what the main must be told with them (or undefined), and clears the chip. */
  take(text: string): string | undefined {
    const t = String(text ?? "").trim();
    const notes: string[] = [];
    const l = this.last && this.now() - this.last.at <= AGE_MAX ? this.last : null;
    if (this.fresh && l) notes.push(`[Fresh start] The user marked that these words are not an answer to your last question ("${short(l.text, 120)}"). Don't take them as the answer to that question; judge from these words alone. If the meaning isn't clear, ask in one sentence.`);
    const lastClause = t.split(/[.,!。]\s*/).filter((x) => x.trim()).pop() ?? t; // the question word must be in the words that trail off
    if (FILLER.test(t) || (TRAILS.test(t) && !ASKS.test(lastClause.trim()))) notes.push(`[Cut-off speech] These words end with "${t.slice(-12)}", so the user may not have finished speaking. Don't take them as approval or an instruction; ask back in one sentence what to do, and stop.${l && !this.fresh ? ` If you can't tell whether they mean your last question ("${short(l.text, 120)}") or the current screen, ask which of the two.` : ""}`);
    this.fresh = false;
    this.hide();
    return notes.length ? notes.join("\n") : undefined;
  }
}
