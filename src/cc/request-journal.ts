// The user's request as a journal line, written by code the moment the words reach the main (2026-12-09, the user asked for this). No model: the words' own endings
// decide. Wide on purpose: a line too many costs a few tokens, a request lost cannot be asked back.
//   kind "request" · said (the words, secrets masked) · id · work + session (the open session's file; relinked to the kept
//   folder when it closes, as role-journal's lines are)
// A role that takes the request carries the id (tasks log "requests"); when it ends well its journal line carries it too, and
// the request line is no longer listed (v2/context.ts handled). Nothing is deleted, so the lines' numbers stay.
import * as mem from "../aide-memory.js";
import * as sessions from "../v2/sessions.js";
import * as floor from "../floor.js";
import { mask } from "./flow.js";

const ASK = [
  /(해|[가-힣])\s?(줘|주라|줄래|주세요|줄\s?수|달라)(?![가-힣])|줬으면|주면 (좋|돼|된)|주지\s?않/,
  /(하|넣|만들|바꾸|고치|빼|합치|없애|옮기|보|가|두|쓰|적|맡기|켜|끄|짜|찾|묻)자(?![가-힣])/,
  /(해|와|겨|쳐|꿔|들어|켜|꺼|빼|려|워|내|둬|놔|써)\s?(봐|라)(?![가-힣])|(해|켜|꺼|바꿔|고쳐|넣어|만들어|지워|치워|보여|알려|찾아|맡겨|돌려|열어|닫아|틀어)(?=[.!, ]|$)/,
  /(알아|찾아|물어|돌아다녀|살펴|확인해|조사해|테스트해)\s?(봐|보|줘)|봐\s?봐/,
  /좋겠|(으면|하면|는\s?게|는\s?건)\s?(더\s?)?(좋|낫|어때|어떨)|하는\s?게\s?맞|(해야|돼야|되어야|야)\s?(되|돼|해|하|겠|할|함)|지\s?말[고자아]|안\s?되게|하게\s?해/,
  /(라|라고)\s?(그래|시켜)(?![가-힣])|라고\s?(해|하자)(?![가-힣])|볼래|야지(?![가-힣])|(해|가|두|바꾸)는\s?게\s?맞/,
  /(^|\s)(다시\s켜|꺼|켜|멈춰|계속해|진행해|시작해|부탁)/,
];

/** Does this utterance ask for something to be done? Code only. */
export function isRequest(said: string): boolean {
  const t = String(said ?? "").replace(/\s+/g, " ").trim();
  if (t.length < 5 || t.startsWith("[") || floor.bare(t)) return false;
  if (/^(둘러\s?보기|말로\s?(설명|해\s?줘)|다시\s?말해\s?줘|잠깐만?)[.!?]?$/.test(t)) return false;
  return ASK.some((r) => r.test(t));
}

export type Pending = { id: string; said: string; at: number };
const AGAIN = 5 * 60_000, YES_REACH = 10 * 60_000;

export class Requests {
  private recent: Pending[] = [];

  /** Write the line for these words when they ask for something. The same words heard again (a new session took them over)
   *  are not written twice. Returns the request's id, or "". */
  note(said: string, work: { id: string; openedAt: number }, now = Date.now()): string {
    try {
      if (!isRequest(said)) return "";
      const was = this.recent.find((r) => r.said === said && now - r.at < AGAIN);
      if (was) return was.id;
      const id = `rq-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const words = mask(said.replace(/\s+/g, " ").trim());
      mem.log({ at: new Date(now).toISOString(), kind: "request", source: "aide:cc", id, work: work.id,
        session: sessions.sessionPath(work.id) || sessions.folder(work.id, work.openedAt),
        title: words.slice(0, 80), said: words.slice(0, 2000), text: `[request] ${words.slice(0, 160)}` } as any);
      this.recent.push({ id, said, at: now });
      if (this.recent.length > 40) this.recent.shift();
      return id;
    } catch { return ""; } // a journal line must never stop a turn
  }

  /** The requests a role started in the turn answering `words` takes: that turn's own; after a bare yes ("Shall I hand it over?" "Yes"),
   *  the last one asked. Anything else takes none: a line shown twice is better than one hidden unhandled. */
  takenBy(words: string, now = Date.now()): string[] {
    const own = [...this.recent].reverse().find((r) => r.said === words);
    if (own) return [own.id];
    const last = this.recent.at(-1);
    return last && floor.bare(words) === "yes" && now - last.at < YES_REACH ? [last.id] : [];
  }
}
