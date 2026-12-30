// The practice application of the first run, in a window of Aide's own browser. Command Center (the welcome page) stays in the
// user's browser, in its own tab; this window comes in front of it while the form is what counts, and goes behind it again when
// Settings or the board is. The page says where the window goes (cc/welcome.html windowPlace); the two pages speak to each other
// over /api/demo/wire. Without that note (the preview, an older page) nothing is opened. Nothing is ever sent from this form.
import { execFile } from "node:child_process";
import * as B from "./first-job-form-browser.js";
import * as C from "./first-run-card.js";
import { CC_URL } from "./open-cc.js";

export type Want = "front" | "ready" | "behind" | "closed";
/** What the window does at a place of the run (the same places as FORM in cc/welcome.html) */
export function wantAt(key: string): Want {
  if (/^(apply\/(?!facts$|skill$)|change\/|yours\/(ready|t\d|gone)$)/.test(key)) return "front";
  if (key === "project/kit") return "ready"; // the place before the form: made ready, unseen
  return /^(project|apply|build|yours)\//.test(key) ? "behind" : "closed";
}
const mine = (url: string) => url.startsWith(`${CC_URL}demo/apply?`) && /[?&]win=1/.test(url);
const FORM_URL = `${CC_URL}demo/apply?step=apply&auto=0&pill=0&one=1&hold=1&win=1`;

const out = (cmd: string, args: string[]) => new Promise<string>((done) => execFile(cmd, args, { timeout: 8000 }, (_, o) => done(String(o ?? "").trim())));
const frontPid = async () => Number(/\d+/.exec(await out("sh", ["-c", "lsappinfo info -only pid $(lsappinfo front)"]))?.[0] ?? 0);
const BROWSER = /Chrome|Chromium|Safari|Firefox|Arc|Brave|Edge|Opera|Vivaldi|Comet|\bDia\b|Zen/;
const activate = (pid: number) => out("osascript", ["-l", "JavaScript", "-e", `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions(2)`]);

let open = false;
/** The form has its window: the Tour is shown there, and follow() brings it to the front */
export const formWindow = () => open;

/** Follows the run from place to place until it is over. */
export function follow(everyMs = 150, log: (l: string) => void = console.log): () => void {
  let at = "", placed = "", tab: B.Tab | null = null, front = false, busy = false, user = 0;
  /** the browser Command Center is in: the one in front while the page speaks of Command Center */
  const seeUser = async () => {
    const pid = await frontPid();
    if (!pid || pid === user) return;
    const cmd = await out("ps", ["-o", "command=", "-p", String(pid)]);
    if (BROWSER.test(cmd) && !cmd.includes("--remote-debugging-port")) user = pid;
  };
  const back = async () => { if (front && user && !B.headless()) await activate(user); front = false; };
  const go = async (want: Want, place: NonNullable<C.Page["place"]>) => {
    if (want === "closed") {
      await back();
      if (tab) await B.closeWindow(tab);
      tab = null; placed = ""; open = false;
      return;
    }
    if (!front && !B.headless()) await seeUser();
    if (want === "behind") return back();
    if (!tab || !(await B.there(tab))) { open = false; tab = await B.openWindow(FORM_URL, mine); placed = ""; }
    open = true;
    const p = JSON.stringify(place);
    if (p !== placed) { placed = p; await B.placeWindow(tab, place); }
    if (want === "front") { front = true; await B.front(tab); }
  };
  const tick = () => {
    if (busy) return;
    const s = C.step(), place = C.page().place;
    if (s?.paused_at && !s.left_at) return;
    const key = s && !s.left_at ? C.keyOf(s) : "", want = wantAt(key);
    if (!place || (want === "closed" && !tab)) { if (!s) clearInterval(timer); at = key; return; }
    if (key === at && !(want === "front" && tab && JSON.stringify(place) !== placed)) return;
    at = key; busy = true;
    void go(want, place).catch((e) => log(`  (first run: the form's window: ${e?.message ?? e})`)).finally(() => { busy = false; });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
