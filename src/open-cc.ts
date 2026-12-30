// The ↗ at the top right of Aide's box (2026-12-07): opens that conversation in Command Center in the current tab.
// Until then the box handed the address to macOS, which made a new Command Center tab on every press. Now a Command Center
// tab already open in Chrome is moved to Settings › Agent tree and brought forward; only without one is a new tab opened.
// "#aide-turn=<turn time>" is Command Center's own link for that (cc/app.html aGotoTurn): Agent tree, at that request. Only the
// part after "#" changes in an open tab, so the page is not loaded again.
import { spawn } from "node:child_process";
import { held } from "./chrome-consent.js";
import { runJxaViaHelper } from "./stage.js";

export const CC_URL = process.env.VS_CC_URL ?? "http://127.0.0.1:8800/";
export const ccLink = (turn: number) => `${CC_URL}#aide-turn=${turn > 0 ? Math.round(turn) : Date.now()}`;
/** Command Center's work board (2026-12-09): the box's "Needs review N" opens it in the tab already open, like the ↗ */
export const boardLink = (kept = false) => `${CC_URL}#svc=cc/work${kept ? "&kept=1" : ""}`;

/** arg: {link}. "ok" when an open Command Center tab was moved to it, else "none". Chrome is not started by looking. */
export const FOCUS_TAB = `function run(argv) {
  const link = JSON.parse(argv[0]).link;
  const origin = (u) => String(u).split('#')[0].split('?')[0].replace('://localhost:', '://127.0.0.1:');
  const c = Application('Google Chrome');
  if (!c.running()) return 'none';
  let hit = null;
  c.windows().forEach((win) => win.tabs().forEach((t, i) => {
    if (origin(t.url()) !== origin(link)) return;
    const now = String(t.url()).indexOf('svc=aide/tree') >= 0; // a tab already on Agent tree first
    if (!hit || (now && !hit.now)) hit = { win: win, i: i + 1, t: t, now: now };
  }));
  if (!hit) return 'none';
  hit.t.url = String(hit.t.url()).split('#')[0] + link.slice(link.indexOf('#'));
  hit.win.activeTabIndex = hit.i; hit.win.index = 1; c.activate();
  return 'ok';
}`;

export async function openCommandCenter(turn: number, d: { jxa?: typeof runJxaViaHelper; open?: (url: string) => void; view?: "work"; kept?: boolean } = {}): Promise<"moved" | "opened"> {
  const link = d.view === "work" ? boardLink(d.kept) : ccLink(turn);
  try {
    // never allowed to steer Chrome: a new tab, and no box from macOS
    if (!d.jxa && (await held())) throw new Error("not allowed");
    if (String(await (d.jxa ?? runJxaViaHelper)(FOCUS_TAB, JSON.stringify({ link }))).trim() === "ok") return "moved";
  } catch {} // no permission to drive Chrome: a new tab, as before
  (d.open ?? ((u) => void spawn("open", [u], { stdio: "ignore" })))(link);
  return "opened";
}
