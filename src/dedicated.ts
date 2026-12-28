// The one place Aide's own Chrome (dedicated profile, CDP port) is started. Everything that needs it goes through here, so none
// of them takes the user's focus (2026-12-06: it jumped up in front of the user while they worked).
//
// Measured 2026-12-06: `open -g -j -n` alone is not enough (Chrome activates itself when its first window opens: the front app
// changed ~1.5 s later). With --no-startup-window Chrome starts with no window at all, the front app stays put, and a tab made
// afterwards with Target.createTarget {background:true} (cdp.ts newBackgroundTab) opens without raising anything.
// A tab the user asks to see ("open and show me") is raised on purpose elsewhere (activate / mux activate), not here.
import { spawnSync } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as P from "./aide-paths.js";

const CHROME_BIN = process.env.VS_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const frontPid = () => String(spawnSync("sh", ["-c", "lsappinfo info -only pid $(lsappinfo front) | tr -dc 0-9"], { encoding: "utf8" }).stdout ?? "").trim();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Aide's one browser: the profile and the port that the job search hands, the program forms and LinkedIn all use, so a
 *  sign-in made once stays for all of them. port 0 means: a sample walk or a test, which takes a free port of its own. 0 is
 *  never passed on to Chrome: it then marks every page as automated (navigator.webdriver) and Google refuses the sign-in
 *  (measured 2026-12-28). */
export function aideBrowser(): { port: number; profile: string } {
  const real = !process.env.HOME || process.env.HOME === userInfo().homedir;
  const usual = real && P.AIDE_HOME() === join(homedir(), ".aide");
  const profile = process.env.VS_BROWSER_PROFILE ?? (usual ? fileURLToPath(new URL("../browser-data", import.meta.url)) : join(P.AIDE_HOME(), "browser-data"));
  return { port: Number(process.env.AIDE_DEDICATED_CDP ?? process.env.VS_CDP_PORT ?? (usual ? 9444 : real ? 9474 : 0)), profile };
}

/** Its window comes in front of the user: only when they are asked to do something there */
export function raiseChrome(port: number) {
  const pid = Number(pidOn(port));
  if (pid) spawnSync("osascript", ["-l", "JavaScript", "-e", `ObjC.import('AppKit'); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); a.unhide; a.activateWithOptions(2)`], { timeout: 8000 });
}

/** Start the dedicated Chrome without bringing it forward and without a window. Returns when it answers on `port`. */
export async function launchDedicatedChrome(port: number, profile: string): Promise<void> {
  const up = async () => { try { return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok; } catch { return false; } };
  if (await up()) return;
  const front = frontPid();
  const app = CHROME_BIN.replace(/\/Contents\/MacOS\/[^/]+$/, "");
  // -g: not in front, -j: hidden, -n: a new instance next to the user's own Chrome (another profile)
  spawnSync("open", ["-g", "-j", "-n", "-a", app, "--args", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--remote-allow-origins=*",
    "--no-first-run", "--no-default-browser-check", "--no-startup-window",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    // a home folder that is not this account's own (a test): Chrome finds no keychain there and macOS asks to make one
    ...(process.env.HOME && process.env.HOME !== userInfo().homedir ? ["--use-mock-keychain"] : [])]);
  for (let i = 0; i < 50; i++) {
    if (await up()) {
      // belt and braces: if anything still took the front, give it back to the app the user was in
      const now = frontPid();
      if (front && now && now !== front) spawnSync("osascript", ["-l", "JavaScript", "-e", `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(front)}).activateWithOptions(2)`]);
      return;
    }
    await wait(200);
  }
  throw new Error(`Aide's Chrome did not answer on port ${port}`);
}

// ---- Back to hidden (2026-12-09, Globex: the application window came up over the user's Chrome and was filled in view) ----
// Started with `open -j`, Chrome stays hidden through new windows and tabs. Raised once ("open and view" activates it), it is no
// longer hidden: the next window it opens (the anchor window when it has none) shows on the user's screen. Hiding it again
// (NSRunningApplication hide) does not hold: the next background tab shows the window again, above the user's other windows
// (measured on a test Chrome). So it is started again, hidden, when nothing in it is lost by that.
const pidOn = (port: number) => String(spawnSync("sh", ["-c", `ps -axo pid=,command= | grep -- "--remote-debugging-port=${port}" | grep -v -- "--type=" | grep -v grep | awk '{print $1}' | head -1`], { encoding: "utf8" }).stdout ?? "").trim();
const isHidden = (pid: string) => String(spawnSync("osascript", ["-l", "JavaScript", "-e", `ObjC.import('AppKit'); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}); a.isNil() ? 'gone' : String(a.hidden)`], { encoding: "utf8" }).stdout ?? "").trim();
/** a tab with nothing of the user's in it */
export const BLANK_TAB = /^(about:blank|chrome:\/\/newtab\/?|chrome:\/\/new-tab-page\/?|chrome-search:\/\/local-ntp)/;

/** Before a hand opens a tab in Aide's Chrome: when that Chrome is running, not hidden, not the app the user is in, and holds
 *  no tab but blank ones, it is quit and started again hidden. busy: a hand of Aide's still works in it (never restarted then).
 *  Returns what was done: "" (nothing), or "restarted". A tab of the user's (a filled form waiting to be sent) keeps it as is. */
export async function rehideDedicatedChrome(port: number, profile: string, busy = false): Promise<string> {
  let pages: { url: string; type: string }[];
  try { pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json(); } catch { return ""; } // off: launch starts it hidden
  const pid = pidOn(port);
  if (!pid || busy || isHidden(pid) !== "false" || frontPid() === pid) return "";
  if (pages.some((t) => t.type === "page" && !BLANK_TAB.test(String(t.url)))) return "";
  try { // a clean quit (no "restore pages?" next time); the process is killed if it does not go
    const ws = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; setTimeout(j, 2000); });
    ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
  } catch {}
  for (let i = 0; i < 40 && pidOn(port); i++) await wait(150);
  if (pidOn(port)) { try { process.kill(Number(pid), "SIGTERM"); } catch {} for (let i = 0; i < 30 && pidOn(port); i++) await wait(150); }
  await launchDedicatedChrome(port, profile);
  return "restarted";
}
