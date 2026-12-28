// Aide or its box is restarted only after the user said so (2026-12-10). That day the main rebuilt and relaunched the box
// on its own, in a turn started by a role's report, and restarts had become something that just happened.
// What counts as the user's go-ahead is decided here, in code, from what was heard, not from the main's reading of it:
//   - the user's own words that ask for a restart ("다시 켜 줘" = "turn it back on", "상자 다시 띄워" = "bring the box up again"), not words about restarts in general
//     (words that also talk about asking, approval, or what happens by itself are not an order);
//   - a yes to a question whose last sentence asks to restart ("… 지금 다시 켤까요?" = "… shall I restart now?"): a bare yes taken by src/floor.ts;
//   - a press of a box button whose label asks for it ("[버튼] … 다시 켜기" = "[button] … restart").
// A go-ahead is used once and lasts GO_MS: a report read later cannot restart on an old yes. Words the code puts in for
// itself ("[자동] …" = "[auto] …") are never one. Command Center's "Restart" button does not come here: it is the user's own press
// (src/restart.ts press: the same restart from there on).
import { bus } from "./events.js";
import { lastReply } from "./floor.js";

export const GO_MS = 10 * 60_000;
/** asks to restart Aide or its box */
export const RESTART_RX = /(다시\s*(켜|켤|키|킬|띄|시작)|껐다\s*(켜|키)|재시작|리스타트|재부팅|\brestart\b|\brelaunch\b)/i;
/** words about restarts that are not an order (asking first, approval, doing it by itself, why) */
export const NOT_ORDER_RX = /(승인|허락|허가|묻고|물어|묻지|물은|말고|하지\s*마|하면\s*안|안\s*돼|않게|자동|왜|문제|버그)/;

type Heard = { text: string; at: number; used: boolean };
let heard: Heard | null = null;

/** what the user just said or pressed (coworker and the main emit "heard"; "[자동] …" ("[auto] …") is code's own) */
export function heardWords(text: string, now = Date.now()) {
  const t = String(text ?? "").trim();
  if (!t || /^\[(자동|auto)\]/i.test(t)) return;
  heard = { text: t, at: now, used: false };
}
bus.on("event", (e: any) => { if (e?.type === "heard" && typeof e.text === "string") heardWords(e.text, e.at ?? Date.now()); });

const lastSentence = (s: string) => String(s ?? "").split(/(?<=[.?!。])\s+|\n+/).map((x) => x.trim()).filter(Boolean).pop() ?? "";

/** is this an order to restart, by itself? */
export function isOrder(text: string): boolean {
  const t = String(text ?? "").replace(/^\[(버튼|button)\]\s*/i, "");
  return RESTART_RX.test(t) && !NOT_ORDER_RX.test(t);
}

/** Why the latest heard words are the user's go-ahead, or "" (not one). reply: src/floor.ts lastReply, given in tests. */
export function goAhead(now = Date.now(), reply: ReturnType<typeof lastReply> = lastReply()): string {
  const h = heard;
  if (!h || h.used || now - h.at > GO_MS) return "";
  if (/^\[(버튼|button)\]/i.test(h.text)) return isOrder(h.text) ? "button" : "";
  if (isOrder(h.text)) return "words";
  if (reply && reply.words.trim() === h.text && reply.answer === "yes" && RESTART_RX.test(lastSentence(reply.q.text))) return "yes";
  return "";
}

/** the go-ahead was used for a restart: it does not start another */
export function useGoAhead() { if (heard) heard.used = true; }

/** tests */
export function resetGoAhead() { heard = null; }
