// The user's OWN LinkedIn profile, with their yes, read once: the page as they see it, nothing clicked, no other person's page,
// no lists. Two ways, the first that can work:
//   (a) their own browser: the page is opened there and the front window is read through the accessibility tree (look.ts).
//       Only with Aide.app and its Accessibility switch.
//   (b) Aide's own browser (the dedicated Chrome, a background tab of it). A sign-in wall is the user's to pass: the tab is
//       shown to them.
// The third way, when neither works, is theirs: More > Save to PDF on LinkedIn (first-job-things.ts picks the file up).
// AIDE_LINKEDIN_URL: the address of "my profile" (tests and the sample walk: a local sample page).
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import * as P from "./aide-paths.js";
import * as R from "./first-job-reach.js";

const ME = () => process.env.AIDE_LINKEDIN_URL ?? "https://www.linkedin.com/in/me/";
export type Read = { ok: true; url: string; text: string; how: "Your browser" | "Aide's browser" } | { ok: false; why: "stopped" | "signin" | "unreadable" };
export type Ways = { /** false: the user skipped, or the job is gone */ on: () => boolean; /** the sign-in is asked of the user */ signIn: (where: "yours" | "mine") => void | Promise<void> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WAIT_SIGNIN = () => Number(process.env.VS_LINKEDIN_SIGNIN_MS ?? 5 * 60_000);

/** A profile page's own address as a short link ("linkedin.com/in/name"), or "" */
export function profileLink(url: string): string {
  const m = /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(url);
  return m && m[1].toLowerCase() !== "me" ? `linkedin.com/in/${m[1]}` : "";
}
const wall = (url: string) => /linkedin\.com\/(?:login|uas\/|authwall|checkpoint|signup|$)/i.test(url);
const bare = (u: string) => u.split(/[?#]/)[0];
/** The sample page: only the very address that was given */
const isSample = (url: string) => !!process.env.AIDE_LINKEDIN_URL && bare(url) === bare(process.env.AIDE_LINKEDIN_URL);

// ---------------------------------------------------------------- (a) the user's browser

const app = () => join(homedir(), "Applications", "Aide.app");
const switchedOn = () => { try { return JSON.parse(readFileSync(join(P.meDir(), "permissions.json"), "utf8"))?.accessibility === true; } catch { return false; } };
/** Can the page be read in the user's own browser? */
// AIDE_BETA: the beta has no Aide.app switches of its own, so it reads in Aide's browser
export const inTheirBrowser = () => process.env.AIDE_BETA !== "1" && R.realHome() && !process.env.AIDE_LINKEDIN_URL && existsSync(app()) && switchedOn();

async function theirs(w: Ways): Promise<Read> {
  const { lookApp } = await import("./look.js");
  const open = () => new Promise<boolean>((done) => execFile("open", [ME()], (e) => done(!e)));
  if (!(await open())) return { ok: false, why: "unreadable" };
  let asked = false, end = Date.now() + 25_000, tries = 0;
  while (w.on() && Date.now() < end) {
    await sleep(2000);
    // Chrome builds the page's tree only when asked: asked for once the plain read came back without it
    const a = await lookApp({ chrome: true, scope: "all", budgetMs: 3000, max: 30_000, ...(tries++ > 1 ? { enhanced: true, waitMs: 500 } : {}) });
    if (!a.ok) { if (/permission|access|손쉬운/i.test(a.why)) break; continue; }
    const url = a.web ?? "";
    if (wall(url)) {
      if (!asked) { asked = true; end = Date.now() + WAIT_SIGNIN(); await w.signIn("yours"); }
      continue;
    }
    // the front window must still be a profile, and the user's own one (only the owner sees these buttons)
    const link = profileLink(url);
    if (asked && !link && /linkedin\.com\//i.test(url)) { asked = false; end = Date.now() + 25_000; await open(); continue; }
    if (link && a.text.length > 200 && /\b(Add profile section|Add section|Enhance profile|Open to)\b/.test(a.text))
      return { ok: true, url: `https://www.${link}`, text: a.text, how: "Your browser" };
  }
  return { ok: false, why: w.on() ? "unreadable" : "stopped" };
}

// ---------------------------------------------------------------- (b) Aide's own browser

const LOOK = `JSON.stringify({ url: location.href, canonical: document.querySelector('link[rel=canonical]')?.href || '', password: !!document.querySelector('input[type=password]'), ready: document.readyState === 'complete', text: (document.querySelector('main') || document.body)?.innerText?.slice(0, 30000) || '' })`;

/** A windowless Chrome of a test's or the preview's: started here, ended with this process */
let own: { pid: number; port: number } | null = null;
const freePort = () => new Promise<number>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
const version = async (port: number) => { try { return await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })).json() as { webSocketDebuggerUrl: string }; } catch { return null; } };

/** Aide's own browser for this Aide home (the same one v2/ab.ts works in): a second Aide on this Mac (a test, the sample walk,
 *  a beta) never gets the first one's. Returns its port, or 0. */
async function browserPort(): Promise<number> {
  const usual = R.realHome() && P.AIDE_HOME() === join(homedir(), ".aide");
  const profile = process.env.VS_BROWSER_PROFILE ?? (usual ? new URL("../browser-data", import.meta.url).pathname : join(P.AIDE_HOME(), "browser-data"));
  const set = Number(process.env.AIDE_DEDICATED_CDP ?? process.env.VS_CDP_PORT ?? 0);
  if (R.realHome()) {
    const port = set || (usual ? 9444 : 9474);
    await (await import("./dedicated.js")).launchDedicatedChrome(port, profile);
    return port;
  }
  if (own && await version(own.port)) return own.port;
  const port = set || await freePort();
  if (await version(port)) return port;
  const bin = process.env.VS_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (!existsSync(bin)) return 0;
  const p = spawn(bin, ["--headless=new", "--mute-audio", "--use-mock-keychain", "--password-store=basic", "--no-first-run", `--remote-debugging-port=${port}`, "--remote-allow-origins=*", `--user-data-dir=${profile}`], { stdio: "ignore" });
  p.unref();
  own = { pid: p.pid!, port };
  process.once("exit", closeOwn);
  for (let i = 0; i < 100; i++) { if (await version(port)) return port; await sleep(100); }
  return 0;
}
export function closeOwn() {
  if (!own) return;
  try { process.kill(own.pid, "SIGTERM"); } catch {}
  own = null;
}

/** One background tab of our own, read only: nothing is clicked or typed in it */
type Tab = { look: () => Promise<string>; go: (url: string) => Promise<void>; show: () => Promise<void>; close: () => Promise<void> };
async function openTab(port: number, url: string): Promise<Tab> {
  const ver = await version(port);
  if (!ver) throw new Error("Aide's browser does not answer");
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("no connection to Aide's browser")); setTimeout(() => rej(new Error("no connection to Aide's browser")), 5000); });
  let n = 0;
  const waiting = new Map<number, (v: any) => void>();
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((res, rej) => {
    const id = ++n, t = setTimeout(() => { waiting.delete(id); rej(new Error(`${method}: no answer`)); }, 10_000);
    waiting.set(id, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send("Target.createTarget", { url, background: true });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  return {
    look: async () => String((await send("Runtime.evaluate", { expression: LOOK, returnByValue: true }, sessionId))?.result?.value ?? ""),
    go: async (to) => void (await send("Page.navigate", { url: to }, sessionId)),
    /** the sign-in is the user's: the tab comes to the front */
    show: async () => {
      await send("Target.activateTarget", { targetId });
      if (R.realHome()) spawnSync("/bin/sh", ["-c", `p=$(ps -axo pid=,command= | grep -- "--remote-debugging-port=${port}" | grep -v -- "--type=" | grep -v grep | awk '{print $1}' | head -1); [ -n "$p" ] && osascript -l JavaScript -e "ObjC.import('AppKit'); \$.NSRunningApplication.runningApplicationWithProcessIdentifier($p).activateWithOptions(2)"`], { timeout: 8000 });
    },
    close: async () => { await send("Target.closeTarget", { targetId }).catch(() => {}); ws.close(); },
  };
}

async function mine(w: Ways): Promise<Read> {
  // under a test's or the preview's home there is no LinkedIn: only a sample page that was given
  if (!R.realHome() && !process.env.AIDE_LINKEDIN_URL) return { ok: false, why: "unreadable" };
  const port = await browserPort();
  if (!port) return { ok: false, why: "unreadable" };
  const tab = await openTab(port, ME());
  try {
    let asked = false, end = Date.now() + 30_000, last = "", again = 0;
    while (w.on() && Date.now() < end) {
      await sleep(1200);
      let p: { url: string; canonical: string; password: boolean; ready: boolean; text: string };
      // a page on its way somewhere answers nothing: looked at again
      try { p = JSON.parse(await tab.look()); } catch { continue; }
      if (wall(p.url) || p.password) {
        if (!asked) { asked = true; end = Date.now() + WAIT_SIGNIN(); await tab.show(); await w.signIn("mine"); }
        continue;
      }
      const link = profileLink(p.url) || (isSample(p.url) ? profileLink(p.canonical) : "");
      // signed in, and somewhere else now (the feed): back to their own profile, once or twice
      if (!link && asked && again < 2) { again++; await tab.go(ME()); end = Date.now() + 30_000; continue; }
      // their own page: what /in/me led to (the sample: the page given). The text has stopped growing
      if (link && p.ready && p.text.length > 100) {
        if (p.text === last) return { ok: true, url: `https://www.${link}`, text: p.text, how: "Aide's browser" };
        last = p.text;
      }
    }
    return { ok: false, why: !w.on() ? "stopped" : asked ? "signin" : "unreadable" };
  } finally { await tab.close(); }
}

export async function readProfile(w: Ways): Promise<Read> {
  try {
    if (inTheirBrowser()) { const r = await theirs(w); if (r.ok || r.why === "stopped") return r; }
    return await mine(w);
  } catch (e: any) { console.log(`  (LinkedIn: ${e?.message ?? e})`); return { ok: false, why: "unreadable" }; }
}
/** "Open my profile": in the user's own browser, for Save to PDF */
export const openProfile = () => void execFile("open", [ME()], () => {});
