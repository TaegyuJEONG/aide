// Stage: the screen the user works on (records on). Hides the automation Chrome window, or brings it out onto the stage screen and fills it.
//   Choosing the screen ("screen" in config/settings.json, or VS_SCREEN): external (default, the first screen that is not the MacBook's), part of a name (e.g. dell), cursor
// Window operations are run by Aide on our behalf: the Accessibility permission is attached to the stably signed Aide,
// so it only needs to be allowed once, even when Aide runs automatically (launchd).
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { settings } from "./settings.js";
import { L } from "./lang.mjs";

const PROFILE = resolve(process.cwd(), "browser-data");
const HELPER = resolve(process.env.HOME ?? "", "Applications/Aide.app");
const CACHE = resolve(process.env.HOME ?? "", "Library/Caches/aide");

export const stageScreen = (): string => process.env.VS_SCREEN ?? (settings() as any).screen ?? "external";

export function automationChromePid(): number {
  try {
    return Number(execFileSync("pgrep", ["-o", "-f", `user-data-dir=${PROFILE}`]).toString().trim());
  } catch {
    throw new Error(L("자동화 Chrome이 꺼져 있어요.", "The automation Chrome is off."));
  }
}

/** Runs a JXA script through Aide and returns the result (out). */
export async function runJxaViaHelper(script: string, arg: string): Promise<string> {
  mkdirSync(CACHE, { recursive: true });
  const id = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;
  const file = resolve(CACHE, `jxa-${id}.js`);
  const log = resolve(CACHE, `jxa-${id}.json`);
  writeFileSync(file, script);
  try {
    await new Promise<void>((res, rej) =>
      execFile("open", ["-n", "-W", HELPER, "--stdout", log, "--stderr", log, "--args", "--osascript", file, arg], { timeout: 20_000 }, (err) =>
        err ? rej(err) : res(),
      ),
    );
    const line = readFileSync(log, "utf8").split("\n").find((l) => l.includes('"osascript"')) ?? "{}";
    const ev = JSON.parse(line);
    if (ev.error === "accessibility_permission") throw new Error("ACCESS");
    if (ev.error || ev.code !== 0) throw new Error(ev.err || ev.error || L("실패", "failed"));
    return ev.out;
  } finally {
    rmSync(file, { force: true });
    rmSync(log, { force: true });
  }
}

/** Screen selection used inside JXA: want = external | cursor | part of a name. If not found, the screen with the menu bar. */
export const PICK_SCREEN_JS = `
function pickScreen(want) {
  const screens = $.NSScreen.screens, m = $.NSEvent.mouseLocation;
  let s = $.NSScreen.mainScreen;
  for (let i = 0; i < screens.count; i++) {
    const c = screens.objectAtIndex(i), cf = c.frame;
    const name = ObjC.unwrap(c.localizedName).toLowerCase();
    if (want === "external") { if (!name.includes("built-in")) { s = c; break; } continue; }
    if (want && want !== "cursor") { if (name.includes(want.toLowerCase())) { s = c; break; } continue; }
    if (m.x >= cf.origin.x && m.x < cf.origin.x + cf.size.width && m.y >= cf.origin.y && m.y < cf.origin.y + cf.size.height) s = c;
  }
  // Cocoa coordinates are measured from the bottom of the first screen, System Events coordinates from the top of the first screen
  const v = s.visibleFrame, primaryH = screens.objectAtIndex(0).frame.size.height;
  return { x: v.origin.x, y: primaryH - (v.origin.y + v.size.height), w: v.size.width, h: v.size.height, name: ObjC.unwrap(s.localizedName) };
}`;

const BROWSER_JS = `
ObjC.import("AppKit");
${PICK_SCREEN_JS}
function run(argv) {
  const [pid, action, want] = JSON.parse(argv[0]);
  const se = Application("System Events");
  const ps = se.processes.whose({ unixId: pid });
  if (ps.length === 0) throw new Error(L("자동화 Chrome이 실행 중이 아님", "The automation Chrome is not running"));
  const p = ps[0];
  if (action === "hide") { p.visible = false; return JSON.stringify({ hidden: true }); }
  if (action === "state") {
    const w = p.windows.length ? p.windows[0] : null;
    return JSON.stringify({ visible: p.visible(), frontmost: p.frontmost(), position: w ? w.position() : null, size: w ? w.size() : null, screen: pickScreen(want) });
  }
  // show: unhide, put it on the stage screen, then bring it to the front. Do not fill the whole screen:
  // keep it at a moderate size on the left so it does not cover the Aide box at the top right (a window the user has already shrunk is left as it is).
  p.visible = true;
  const s = pickScreen(want);
  const tw = Math.min(1280, Math.round(s.w * 0.66)), th = Math.round(s.h * 0.9);
  for (let i = 0; i < p.windows.length; i++) {
    const w = p.windows[i];
    const [x, y] = w.position(), [cw, ch] = w.size();
    const onStage = x >= s.x && y >= s.y && x + cw <= s.x + s.w + 1 && y + ch <= s.y + s.h + 1;
    const tooBig = cw > s.w * 0.9 || ch > s.h * 0.97;
    if (!onStage || tooBig) {
      w.size = [tw, th];
      w.position = [s.x + 24, s.y + Math.round((s.h - th) / 2)];
    }
  }
  p.frontmost = true;
  return JSON.stringify({ shown: true, screen: s.name });
}`;

export type BrowserState = { visible: boolean; frontmost: boolean; position: number[] | null; size: number[] | null; screen: { x: number; y: number; w: number; h: number; name: string } };

/** Automation Chrome window: hide (hidden) · show (to the front at a moderate size on the left of the stage screen) · state (current state) */
export async function browserWindow(action: "hide" | "show" | "state"): Promise<any> {
  return JSON.parse(await runJxaViaHelper(BROWSER_JS, JSON.stringify([automationChromePid(), action, stageScreen()])));
}

/** Stops any sound or video playing in all tabs of the automation Chrome (reset: back to the initial state). Directly over CDP, without AI. */
export async function pauseMedia(port = Number(process.env.VS_CDP_PORT ?? 9444)): Promise<number> {
  const pages = ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]).filter((t) => t.type === "page");
  let paused = 0;
  await Promise.all(
    pages.map(
      (t) =>
        new Promise<void>((res) => {
          const ws = new WebSocket(t.webSocketDebuggerUrl);
          const done = () => (clearTimeout(timer), ws.close(), res());
          const timer = setTimeout(done, 3000);
          ws.onopen = () =>
            ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: `[...document.querySelectorAll("video,audio")].filter(m => !m.paused).map(m => m.pause()).length`, returnByValue: true } }));
          ws.onmessage = (m) => ((paused += Number(JSON.parse(String(m.data)).result?.result?.value ?? 0)), done());
          ws.onerror = done;
        }),
    ),
  );
  return paused;
}
