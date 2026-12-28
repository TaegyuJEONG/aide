// Full desktop control: handed to Aide --desktop (Aide holds the Accessibility permission).
import { L } from "./lang.mjs";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { NO_AX } from "./cant-see.js";

const APP = resolve(process.env.HOME ?? "", "Applications/Aide.app");
const DIR = resolve(process.env.HOME ?? "", "Library/Caches/aide/capture");

export type Element = { role: string; name: string; x: number; y: number; w: number; h: number };

export function desktop(cmd: Record<string, unknown>): any {
  mkdirSync(DIR, { recursive: true });
  const log = resolve(DIR, `desktop-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`);
  try {
    spawnSync("open", ["-n", "-W", APP, "--stdout", log, "--stderr", log, "--args", "--desktop", JSON.stringify(cmd)], { timeout: 20_000 });
    const line = readFileSync(log, "utf8").split("\n").find((l) => l.includes('"desktop"')) ?? "{}";
    const ev = JSON.parse(line);
    if (ev.error === "accessibility_permission") throw new Error(NO_AX());
    if (ev.error) throw new Error(ev.error);
    return ev;
  } finally {
    rmSync(log, { force: true });
  }
}

/** desktop() without holding the event loop (the key press reads the screen while the words are still coming). */
export function desktopAsync(cmd: Record<string, unknown>, timeoutMs = 8000): Promise<any> {
  mkdirSync(DIR, { recursive: true });
  const log = resolve(DIR, `desktop-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`);
  return new Promise((res, rej) => {
    // `open -W` may say "Unable to block on application" when Aide finishes first: the answer is in the log all the same
    execFile("open", ["-n", "-W", APP, "--stdout", log, "--stderr", log, "--args", "--desktop", JSON.stringify(cmd)], { timeout: timeoutMs }, () => {
      try {
        const line = readFileSync(log, "utf8").split("\n").find((l) => l.includes('"desktop"'));
        if (!line) return rej(new Error(L("Aide가 답하지 않았어요", "Aide.app did not answer")));
        const ev = JSON.parse(line.normalize("NFC"));
        if (ev.error === "accessibility_permission") return rej(new Error(NO_AX()));
        if (ev.error) return rej(new Error(ev.error));
        res(ev);
      } catch (e) { rej(e); } finally { rmSync(log, { force: true }); }
    });
  });
}

/** Position info of the last screenshot taken: screenshot pixels → global screen coordinates */
export type Geom = { originX: number; originY: number; scale: number; width: number; height: number };
export const toGlobal = (g: Geom, sx: number, sy: number) => ({ x: g.originX + sx / g.scale, y: g.originY + sy / g.scale });
