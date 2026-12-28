// Full-screen capture: left to the helper app (Aide). The screen recording permission is attached to Aide, so it only needs to be allowed once.
import { L } from "./lang.mjs";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { NO_SCREEN } from "./cant-see.js";
import { meDir } from "./aide-paths.js";
import { step as firstRunStep } from "./first-run-card.js";

const APP = resolve(process.env.HOME ?? "", "Applications/Aide.app");
const DIR = resolve(process.env.HOME ?? "", "Library/Caches/aide/capture");

export type ScreenShot = { pngBase64: string; display: string; width: number; height: number; originX: number; originY: number; scale: number };

/** First run: no picture is taken until the helper app has reported Screen Recording on (me/permissions.json, written by
 *  helper Perms.swift). Without this, the first picture would make macOS ask "Aide would like to record this computer's
 *  screen" in the middle of the welcome, before the user got to the switch. After the first run the helper's own check
 *  (CGPreflightScreenCaptureAccess, which never asks) is the guard. */
export function firstRunScreenClosed(): boolean {
  if (!firstRunStep()) return false;
  try { return JSON.parse(readFileSync(resolve(meDir(), "permissions.json"), "utf8"))?.screen !== true; } catch { return true; }
}

/** Capture the screen the user is looking at (the screen the mouse is on). On failure, throw with the reason */
/** mark: draw a red marker at the position to click (global screen coordinates) */
export function captureScreen(maxWidth = 1600, mark?: { x: number; y: number }): Promise<ScreenShot> {
  if (firstRunScreenClosed()) return Promise.reject(new Error(NO_SCREEN()));
  mkdirSync(DIR, { recursive: true });
  const id = Date.now();
  const out = resolve(DIR, `screen-${id}.png`);
  const log = resolve(DIR, `screen-${id}.json`);
  return new Promise((res, rej) => {
    const p = spawn("open", ["-n", "-W", APP, "--stdout", log, "--stderr", log, "--args", "--capture", out, "--max", String(maxWidth), ...(mark ? ["--mark", `${mark.x},${mark.y}`] : [])], {
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      p.kill();
      rej(new Error(L("화면 캡처가 너무 오래 걸려요", "The screen capture is taking too long")));
    }, 10_000);
    p.on("exit", () => {
      clearTimeout(timer);
      try {
        const line = readFileSync(log, "utf8").split("\n").find((l) => l.includes('"capture"')) ?? "{}";
        const ev = JSON.parse(line);
        if (ev.error) throw new Error(ev.error === "screen_recording_permission" ? NO_SCREEN() : ev.error);
        res({ pngBase64: readFileSync(out).toString("base64"), display: ev.display, width: ev.width, height: ev.height, originX: ev.originX, originY: ev.originY, scale: ev.scale });
      } catch (e) {
        rej(e);
      } finally {
        rmSync(out, { force: true });
        rmSync(log, { force: true });
      }
    });
  });
}
