// A role box that ends on a question (2026-12-07; the question alone did not say what it was about, an answer should change the box, and question boxes piled up). What is read from a role's end report, and how the user's words are told apart as an answer. No model, no screen:
// cc/main.ts keeps the open questions and closes them, coworker.ts draws them.
import { QUESTION } from "./short-reply.js";
import { isOpen, questionSentence } from "./ask-buttons.js";
import { eitherOr } from "./ask-choices.js";
import { isChoice } from "./choice.mjs";
import { applyLabel, choiceQuestion, isShowLine, isViewLabel, showLabel, tellLabel, withoutViewQuestion } from "./show.js";

export type Ask = {
  question: string;
  /** one or two lines: what was done and what an answer starts ("§맥락" (context), else the report's own first sentences) */
  context: string;
  /** the positive button, named after what happens ("Take a tour", "Start"). "" when the question is not a yes/no one */
  yes: string;
  /** the other button ("No" / "Later") */
  no: string;
  /** "Shall we do A, or B?": both buttons are answers (yes = A, no = B); "no" does not close the work */
  either?: boolean;
  /** code's own "Take a tour or Explain aloud" (viewAsk). tell: what is read for Explain aloud. then: the role's own question, put back
   *  in its box once the work was shown or told */
  choice?: { pending: boolean; tell: string; then?: Ask };
};

const en = () => String(process.env.VS_LOCALE ?? "ko").toLowerCase().startsWith("en");
const ASKING = /[?？]|까요|해\s?주세요|눌러\s?주세요/;
const plain = (t: string) => String(t ?? "").replace(/\*\*|__|`/g, "").replace(/^\s*[-*]\s+/gm, "").replace(/\s+/g, " ").trim();
// A line break ends a sentence too: a list without periods before the question was read as one sentence with it, the
// question was cut at 200 characters and lost its "Yes / No" (2026-12-07, a Career Coach report).
const sentences = (t: string) => String(t ?? "").split(/\n+/).flatMap((l) => plain(l).split(/(?<=[.?？!。])\s+/)).map((x) => x.trim()).filter(Boolean);
const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

const CONTEXT_LINE = /^[ \t]*§\s*맥락[:\s]+(.+)$/;
const ANSWER_LINE = /^[ \t]*§\s*답[:\s]+([^|\n]+)\|([^|\n]+)$/;
const BUTTON_LINE = /^[ \t]*§\s*버튼\s+(.+?)\s*$/;
/** the lines this file reads: not part of the report's details */
export const isAskLine = (line: string) => CONTEXT_LINE.test(line) || ANSWER_LINE.test(line) || BUTTON_LINE.test(line) || isShowLine(line);

/** words inside quotes are told, not asked ("The \"Shall I continue?\" question has the same risk…") */
const unquoted = (t: string) => t.replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’|「[^」\n]*」/g, "“”");
/** The question in a role's spoken report (outside quotes): its "?" sentence, also with a line or two added after it
 *  ("Shall I restart it? On restart … gets applied.", src/ask-buttons.ts questionSentence), else a last sentence that asks without "?".
 *  A question in the middle of the report, or one only quoted, is not one (2026-12-07: a Coder's report quoting
 *  "Shall I continue the interrupted work?" in its middle left its box waiting for an answer, and the user's next "yes" lost its context). */
export function questionIn(head: string): string {
  const marked = questionSentence(sentences(head).join("\n"));
  if (marked) return marked; // whole: the box folds it and opens it (helper askBlock)
  const last = sentences(head).pop() ?? "";
  const u = unquoted(last);
  return ASKING.test(u) && !IF_THEN_TELL.test(u) ? last : "";
}
/** "tell me if … does not work" ("…가 안 되면 말해 주세요"): told for later, nothing to answer now (2026-12-08, an Application Writer's report ended on it,
 *  its box waited for an answer and "Open and view" never came). Not when it also asks ("?"). */
const IF_THEN_TELL = /^[^?？]*면[^?？]*(말해|말씀해|알려)\s?주세요[.!]?\s*$/;

/** The spoken report above the question, line by line: what the box shows when it is opened. */
export function askBody(report: string, question: string): string {
  const body = String(report ?? "").split("§")[0].split("\n")
    .map((l) => l.replace(/\*\*|__|`/g, "").replace(/^\s*[-*]\s+/, "· ").replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n");
  const at = body.lastIndexOf(question);
  return (at < 0 ? body : body.slice(0, at) + body.slice(at + question.length)).trim();
}

/** A role's whole end report → its open question, or null when it asks nothing. */
export function parseAsk(report: string): Ask | null {
  const raw = String(report ?? "");
  const head = raw.split("§")[0];
  const lines = raw.split("\n");
  const given = lines.map((l) => CONTEXT_LINE.exec(l)?.[1]).filter((x): x is string => !!x).slice(0, 2).map(plain);
  const choice = lines.map((l) => ANSWER_LINE.exec(l)).filter((m): m is RegExpExecArray => !!m).pop();
  // a role continued from before this rule still writes "§버튼 둘러보기" (button: take a tour): the same question. "§버튼 실측" (button: measurement) is gone.
  const tour = lines.some((l) => /^(둘러보기|보여\s*줘|다음|tour|show me|next)$/i.test(BUTTON_LINE.exec(l)?.[1] ?? ""));
  const asked = questionIn(head);
  const asks = !!asked;
  if (!asks && !choice && !tour) return null;
  const question = asks ? asked : tour ? (en() ? "Want a tour?" : "둘러볼까요?") : (en() ? "Go ahead like this?" : "이대로 할까요?");
  const before = sentences(head).filter((x) => x !== question && !ASKING.test(unquoted(x)));
  const context = given.length ? given.join("\n") : before.slice(0, 2).join(" ");
  // the buttons follow the question: two choices, yes / no, or (open question) only "Later"
  const pair = eitherOr(question);
  let yes = "", no = en() ? "Later" : "나중에", either = false;
  const given2 = choice ? [cut(plain(choice[1]), 14), cut(plain(choice[2]), 14)] : null;
  // "§답 … | 아니요" (answer … | no) under an "A or B" question: the report's names are not the two choices, the question's are. Kept when
  // the second choice is itself a putting off ("shall we do it later") and the report names it so.
  const yesNo = !!given2 && (/^(네|예|yes)$/i.test(given2[0]) || /^(아니(요|오)?|아뇨|no)$/i.test(given2[1])
    || (!!pair && /^(나중|취소|그만)/.test(given2[1]) && !/나중|이따|말까|그만|둘까|미룰|취소/.test(pair[1])));
  if (given2 && !(yesNo && (pair || isChoice(question)))) { [yes, no] = given2; either = !!pair && !/^(아니|나중에|취소|그만|no\b|later\b)/i.test(no); }
  else if (tour) yes = showLabel();
  else if (pair) { [yes, no] = pair; either = true; }
  else if (/[?？]\s*$|까요/.test(question) && !isOpen(question) && !isChoice(question)) { yes = en() ? "Yes" : "네"; no = en() ? "No" : "아니요"; }
  return { question, context, yes, no, ...(either ? { either } : {}) };
}

/** Something visible changed: the box asks how to see it, with two buttons, whatever the role wrote (2026-12-08; rule:
 *  a screen change asks between a tour and a spoken explanation). prior: the role's own question.
 *  ready: a tour script is there ("The tour is ready …"). */
export function viewAsk(report: string, prior: Ask | null, pending = false, ready = false): Ask {
  const head = String(report ?? "").split("§")[0].trim();
  const told = withoutViewQuestion(head) || head;
  const given = String(report ?? "").split("\n").map((l) => CONTEXT_LINE.exec(l)?.[1]).filter((x): x is string => !!x).slice(0, 2).map(plain);
  const context = prior?.context || given.join("\n") || sentences(told).filter((x) => !ASKING.test(unquoted(x))).slice(0, 2).join(" ");
  // the role's offer to show it is this same question; anything else it asks waits behind it
  const then = prior && !isViewLabel(prior.yes) && !/둘러\s?볼|둘러보기|보여\s?드릴|\btour\b|show it to you/i.test(prior.question) ? prior : undefined;
  return { question: choiceQuestion(pending, ready), context, yes: pending ? applyLabel() : showLabel(), no: tellLabel(),
    choice: { pending, tell: told, ...(then ? { then } : {}) } };
}

// the first word of an answer ("네" (yes), "응 그렇게 해" (yeah, do that), "아니 파란색으로" (no, in blue))
const FIRST = /^(네|넵|넹|예|응|어|음|그래|그래요|좋아|좋아요|좋습니다|오케이|ok|okay|yes|yeah|yep|sure|nope|later|no|아니|아니요|아니오|아뇨|나중에|이따|이따가|됐어|됐어요|괜찮아|괜찮아요|맞아|맞아요|그렇게|이대로|그대로|그걸로|해|해줘|하자|해라|가자|보자|시작|시작해|시작하자|진행|진행해|부탁해|부탁해요|둘러보자|둘러보기|보여줘|보여|건너뛰어)$/i;
const PHRASE = /^(그렇게|이대로|그대로)?\s*(해\s*줘|해\s*주세요|하자|진행해|시작해|만들자|넣어\s*줘|보여\s*줘|둘러\s*보자)/;
const NO_ONLY = /^(아니(요|오)?|아뇨|no|nope|later|not now|나중에(\s*(할게|해|하자|볼게))?|이따(가)?|됐어(요)?|괜찮아(요)?|하지\s*마(세요)?|건너뛰(어|자))[\s.!~요]*$/i;

/** Are these words an answer to the question just read (and not another piece of talk)? */
export function isAnswer(words: string, a?: Pick<Ask, "yes" | "no">): boolean {
  const t = String(words ?? "").trim();
  if (!t || t.startsWith("[")) return false;
  const said = t.replace(/[\s.!?~,]+/g, "");
  if (a && [a.yes, a.no].some((l) => l && said.startsWith(l.replace(/\s+/g, "")))) return true;
  // A question back, or a long talk that only starts with "어"/"음" (a filler, not a yes), does not answer the box: the box
  // stays open (2026-12-07, src/short-reply.ts). The words still reach the main with the question beside them.
  if (QUESTION.test(t)) return false;
  const first = t.split(/[\s,.!?~]+/).filter(Boolean)[0] ?? "";
  if (/^(어|음)$/.test(first) && said.length > 12) return false;
  return FIRST.test(first.replace(/요$/, "")) || FIRST.test(first) || PHRASE.test(t) || NO_ONLY.test(t);
}

/** Only a no or a "later", nothing else asked for */
export const isNo = (words: string) => NO_ONLY.test(String(words ?? "").trim());
