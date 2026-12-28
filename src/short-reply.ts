// Words that code answers without the model: only when the WHOLE utterance is a short reply.
// A pattern that matched a phrase anywhere in the words once took a new request as "나중에" (later) and the main never got it.
// So: every pattern here matches the words from
// start to end, and words that ask something (a question mark, a question word) are never taken. Anything else goes to
// the main, which may still treat it as the answer.

/** the words are a question: a question mark or a question word */
export const QUESTION = /[?？]|(^|\s)(뭐|뭔|뭘|무엇|무슨|어디|언제|왜|누가|누구|어떻게|어떤|어느|몇|얼마)/;
/** the words ask something: a question, or a request to find out (then they are the main's) */
export const ASKS_SOMETHING = new RegExp(`${QUESTION.source}|파악|확인|알아\\s*봐|알려`);

/** `re` matches the whole words (it is anchored) and they ask nothing */
export function isReply(re: RegExp, text: string): boolean {
  const t = String(text ?? "").trim();
  return !!t && !ASKS_SOMETHING.test(t) && re.test(t);
}
