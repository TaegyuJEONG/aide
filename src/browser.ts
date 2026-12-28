// Common helper that connects to the Chrome dedicated to automation.
//
// A Chrome started with Stagehand's localBrowser.launch() shut down together with the command when it ended,
// and the cookies (login, consent state) were not saved to disk at that point.
// So the automation Chrome is started once (started automatically if it is off) and each time we only connect.
// Chrome stays on after the command ends. Music keeps playing too.
import { launchDedicatedChrome } from "./dedicated.js";
import { resolve } from "node:path";
import { localBrowser, Stagehand } from "@browserbasehq/stagehand";
import { claudeModel } from "./claude.js";
import { newBackgroundTab } from "./cdp.js";

const PORT = Number(process.env.VS_CDP_PORT ?? 9444);
const PROFILE = resolve(process.cwd(), "browser-data");

async function cdpReady(): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok;
  } catch {
    return false;
  }
}

/** If there is no window (tab) at all, open one. On macOS Chrome stays running even when its windows are closed, and it can't be attached to in that state. */
async function ensureWindow() {
  try {
    const pages = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as any[]).filter((t) => t.type === "page");
    if (!pages.length) await newBackgroundTab("about:blank", true); // /json/new brings the window to the front
  } catch {}
}

export async function ensureChrome() {
  // Start it in the background without a window, so it doesn't jump to the front (dedicated.ts)
  if (!(await cdpReady())) await launchDedicatedChrome(PORT, PROFILE);
  return ensureWindow();
}

// If an earlier run ended without stagehand.close(), a session remains in the Stagehand extension (service worker) inside Chrome
// and "A Stagehand instance is already initialized" occurs. Closing that worker makes Chrome start a new one, which resets it.
async function resetStagehandWorker() {
  const targets: any[] = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const ext = targets.find((t) => t.url.includes("/offscreen/service-worker-heartbeat"))?.url.split("/")[2];
  for (const t of targets) {
    if (ext && t.url.startsWith(`chrome-extension://${ext}/`)) await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`);
  }
  await new Promise((r) => setTimeout(r, 1500));
}

/** Stagehand sometimes hangs on a freshly started Chrome instead of returning the error through the Promise: set a time limit */
const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`browser context: ${what} exceeded ${ms}ms`)), ms))]);

export async function openBrowser() {
  // If the dedicated Chrome is off, turn it on. A freshly started Chrome briefly refuses attachment with "Could not find browser context":
  // wait until it attaches and try again (up to about 10 seconds).
  await ensureChrome();
  let lastErr: any;
  for (let i = 0; i < 12; i++) {
    try {
      let browser = await within(localBrowser.connect({ cdpUrl: `http://127.0.0.1:${PORT}` }), 8000, "connect");
      let stagehand;
      try {
        stagehand = await within(Stagehand.create({ browser, model: claudeModel as any }), 8000, "Stagehand.create");
      } catch (err: any) {
        if (!String(err.message).includes("already initialized")) throw err;
        await resetStagehandWorker();
        browser = await localBrowser.connect({ cdpUrl: `http://127.0.0.1:${PORT}` });
        stagehand = await Stagehand.create({ browser, model: claudeModel as any });
      }
      const page = (await within(browser.context.activePage(), 8000, "activePage")) ?? (await within(browser.context.newPage(), 8000, "newPage"));
      return { browser, stagehand, page };
    } catch (err: any) {
      lastErr = err;
      if (!/browser context|not initialized|connection closed|ECONNREFUSED|fetch failed|Target closed/i.test(String(err?.message ?? err))) throw err;
      await ensureChrome().catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw lastErr;
}

/** Only disconnects. browser.close() shuts down the connected Chrome itself, so it is not called. */
export async function disconnect({ stagehand }: { stagehand: any }) {
  await stagehand.close().catch(() => {});
}
