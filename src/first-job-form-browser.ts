// Aide's own browser for a program's application form: the one Chrome Aide always uses (dedicated.ts aideBrowser: fixed port,
// one profile), never the user's Chrome. The send guard of the application Writers (v2/sendguard.mjs) goes into every
// document before the page's own scripts, and this file has no way to press a button that sends: there is no mouse here, and
// the one press it has (first-job-form-page.ts) refuses. While a sign-in is the user's, Aide is attached to nothing there
// (letGo) and only sees the tabs' addresses from outside.
// VS_CHROME: another Chrome. VS_FORM_HEADLESS=1: no window (tests, the sample walk). VS_FORM_BROWSER=off: none at all.
// VS_FORM_PROVIDERS: more sign-in addresses (the tests' own page standing in for Google).
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { aideBrowser, launchDedicatedChrome, raiseChrome } from "./dedicated.js";
// @ts-ignore: a plain .mjs (cdpmux.mjs uses it too)
import { ARM_EXPR, DISARM_EXPR, guardSource } from "./v2/sendguard.mjs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const headless = () => process.env.VS_FORM_HEADLESS === "1";
/** A home that is not this account's own: the sample walk and the tests */
export const sampleHome = () => !!process.env.HOME && process.env.HOME !== userInfo().homedir;
export const profileDir = () => aideBrowser().profile;

const chrome = (): string | null => [process.env.VS_CHROME, ...["/Applications", join(homedir(), "Applications")].flatMap((d) =>
  [join(d, "Google Chrome.app/Contents/MacOS/Google Chrome"), join(d, "Chromium.app/Contents/MacOS/Chromium")])].find((f) => f && existsSync(f)) ?? null;

type Conn = { ws: WebSocket; next: number; wait: Map<number, { res: (v: any) => void; rej: (e: Error) => void }> };
/** One document tree Aide can read: a tab, or a frame of another site in it */
type Session = { id: string; target: string; type: string; parent?: string; status?: number };
let conn: Conn | null = null, child: ChildProcess | null = null, opening: Promise<Conn> | null = null;
const sessions = new Map<string, Session>();
/** the isolated world of each document read so far */
const worlds = new Map<string, number>();

export function call(method: string, params: object = {}, sessionId?: string, timeoutMs = 15_000): Promise<any> {
  const c = conn;
  if (!c || c.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("the browser is closed"));
  return new Promise((res, rej) => {
    const id = c.next++, timer = setTimeout(() => { c.wait.delete(id); rej(new Error(`${method}: no answer`)); }, timeoutMs);
    c.wait.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
    c.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

/** On top of the guard, only here: Aide presses nothing that submits, so while a hand is at work NO form is submitted, also
 *  not by a button that looks like a middle step ("Next"), which the guard lets through for the Writers. */
const NO_SUBMIT = `(() => { if (window.__aideNoSubmit) return; window.__aideNoSubmit = 1;
  const armed = () => !!window.__aideGuard && window.__aideGuard.armed(), own = HTMLFormElement.prototype.submit;
  window.addEventListener("submit", (e) => { if (armed()) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  HTMLFormElement.prototype.submit = function () { if (!armed()) return own.call(this); };
})();`;

/** Everything a new tab or frame needs before its own scripts run: the send guard, and frames of other sites held until
 *  they have it too. */
async function prepare(sid: string, type: string) {
  const quiet = (p: Promise<any>) => p.catch(() => null);
  await quiet(call("Page.enable", {}, sid));
  // marks []: with no marks every control that sends counts, whatever the page holds (the guard fails closed)
  await quiet(call("Page.addScriptToEvaluateOnNewDocument", { source: guardSource([]), runImmediately: true }, sid));
  await quiet(call("Page.addScriptToEvaluateOnNewDocument", { source: NO_SUBMIT, runImmediately: true }, sid));
  await quiet(call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sid));
  if (type === "page") await quiet(call("Network.enable", {}, sid));
  await quiet(call("Runtime.runIfWaitingForDebugger", {}, sid));
}
function event(m: any) {
  if (m.method === "Target.attachedToTarget") {
    const { sessionId, targetInfo } = m.params;
    if (!/^(page|iframe)$/.test(targetInfo.type)) return void call("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    sessions.set(sessionId, { id: sessionId, target: targetInfo.targetId, type: targetInfo.type, parent: m.sessionId });
    void prepare(sessionId, targetInfo.type);
  } else if (m.method === "Target.detachedFromTarget") sessions.delete(m.params.sessionId);
  else if (m.method === "Target.targetInfoChanged") {
    const t = m.params.targetInfo;
    if (t.type !== "page") return;
    const at = `${t.url} ${t.title}`, was = addresses.get(t.targetId);
    addresses.set(t.targetId, { at, n: was ? was.n + (was.at === at ? 0 : 1) : 0 });
    // on its way to a sign-in provider: let go at once
    if (provider(t.url)) void detach(t.targetId);
  }
  else if (m.method === "Network.responseReceived" && m.params.type === "Document") {
    const s = sessions.get(m.sessionId);
    if (s && m.params.frameId === s.target) s.status = m.params.response.status;
  }
}

async function dial(port: string): Promise<Conn> {
  const v: any = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl), c: Conn = { ws, next: 1, wait: new Map() };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("no connection to the browser")); });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.method) return event(m);
    const w = c.wait.get(m.id);
    if (!w) return;
    c.wait.delete(m.id);
    m.error ? w.rej(new Error(m.error.message)) : w.res(m.result);
  };
  ws.onclose = () => { if (conn === c) { conn = null; sessions.clear(); worlds.clear(); } for (const w of c.wait.values()) w.rej(new Error("the browser is closed")); };
  return c;
}
/** A sample walk's or a test's browser keeps the port it was given here, so a restart finds it */
const portFile = () => join(profileDir(), "aide-port");
const portNow = () => { try { return readFileSync(portFile(), "utf8").trim(); } catch { return ""; } };
const freePort = () => new Promise<number>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
/** A browser of its own, ended or left by this module: only under a test or the sample walk */
const apart = () => headless() || sampleHome();
let usedPort = 0;

/** The connection to Aide's own browser, which is started when it is not running. */
export function browser(): Promise<Conn> {
  if (conn?.ws.readyState === WebSocket.OPEN) return Promise.resolve(conn);
  return opening ??= (async () => {
    if (process.env.VS_FORM_BROWSER === "off") throw new Error("the form browser is switched off");
    const { port: set, profile } = aideBrowser();
    if (!apart()) {
      if (!chrome()) throw new Error("Google Chrome is not on this Mac");
      await launchDedicatedChrome(usedPort = set, profile);
      conn = await dial(String(set));
    } else {
      // one that is running already (Aide was restarted): the same window goes on
      if (portNow()) try { conn = await dial(portNow()); usedPort = Number(portNow()); } catch { rmSync(portFile(), { force: true }); }
      if (!conn) {
        const bin = chrome();
        if (!bin) throw new Error("Google Chrome is not on this Mac");
        mkdirSync(profile, { recursive: true });
        const port = usedPort = set || await freePort();
        child = spawn(bin, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--no-first-run", "--no-default-browser-check", "--mute-audio", "--window-size=1000,900",
          ...(headless() ? ["--headless=new"] : []), "--use-mock-keychain", "--password-store=basic", "about:blank"], { stdio: "ignore", detached: !headless() });
        child.on("error", () => {});
        // a window the user sees outlives a restart of Aide; one nobody sees ends with the process that made it
        if (headless()) { const mine = child; process.once("exit", () => { try { mine.kill("SIGKILL"); } catch {} }); }
        child.unref();
        writeFileSync(portFile(), String(port));
        for (let i = 0; i < 150 && !conn; i++) {
          await sleep(100);
          conn = await dial(String(port)).catch(() => null);
          if (child.exitCode !== null) break;
        }
        if (!conn) throw new Error("the browser did not start");
      }
    }
    sessions.clear(); worlds.clear(); addresses.clear();
    await call("Target.setDiscoverTargets", { discover: true });
    return conn!;
  })().finally(() => { opening = null; });
}
/** The port Aide's browser answers on, starting it when needed (first-job-linkedin.ts) */
export async function port(): Promise<number> { await browser(); return usedPort; }

// ---------------------------------------------------------------- a sign-in is the user's: Aide lets go

/** Pages that only sign a person in. Aide never attaches to one, so nothing of Aide's runs there. */
const PROVIDERS = /^https:\/\/(accounts\.google\.[a-z.]+|accounts\.youtube\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|github\.com\/(login|session)|([a-z]+\.)?linkedin\.com\/(uas|checkpoint|login)|([a-z]+\.)?facebook\.com\/(login|dialog))/i;
export const provider = (url: string) => PROVIDERS.test(url) || (!!process.env.VS_FORM_PROVIDERS && new RegExp(process.env.VS_FORM_PROVIDERS).test(url));
/** How often each tab's address or title changed, as the browser reports it (also a reload of the same address) */
const addresses = new Map<string, { at: string; n: number }>();

/** The tab and the ones it opened, the oldest first. Seen from outside: nothing is attached. */
async function mine(tab: Tab): Promise<any[]> {
  await browser();
  const all: any[] = (await call("Target.getTargets")).targetInfos.filter((t: any) => t.type === "page");
  const ids = new Set([tab.target]);
  for (let grew = true; grew;) { grew = false; for (const t of all) if (!ids.has(t.targetId) && ids.has(t.openerId)) { ids.add(t.targetId); grew = true; } }
  return all.filter((x) => ids.has(x.targetId));
}
/** What can be seen without touching the pages: their addresses, and how often they changed. signingIn: a sign-in
 *  provider's page is among them. */
export async function outside(tab: Tab): Promise<{ mark: string; signingIn: boolean }> {
  const all = await mine(tab);
  return { mark: all.map((t) => `${t.targetId} ${t.url} ${addresses.get(t.targetId)?.n ?? 0}`).sort().join("\n"), signingIn: all.some((t) => provider(t.url)) };
}
async function detach(target: string) {
  for (const s of [...sessions.values()]) if (s.target === target) {
    sessions.delete(s.id);
    for (const k of worlds.keys()) if (k.startsWith(`${s.id}|`)) worlds.delete(k);
    await call("Target.detachFromTarget", { sessionId: s.id }).catch(() => {});
  }
}
/** Aide is attached to none of the tab's pages any more, until it looks again */
export async function letGo(tab: Tab) { for (const t of await mine(tab)) await detach(t.targetId); }

async function attach(target: string): Promise<Session> {
  const have = [...sessions.values()].find((s) => s.target === target);
  if (have) return have;
  const { sessionId } = await call("Target.attachToTarget", { targetId: target, flatten: true });
  const s = sessions.get(sessionId) ?? { id: sessionId, target, type: "page" };
  sessions.set(sessionId, s);
  await prepare(sessionId, "page");
  return s;
}

export type Tab = { target: string };
/** The form's page in a tab of Aide's browser. The tab of the last program is used again. why: it did not load. */
export async function openTab(url: string, have?: string): Promise<{ tab: Tab; why: string }> {
  await browser();
  const pages = (await call("Target.getTargets")).targetInfos.filter((t: any) => t.type === "page");
  // in the one browser a blank tab may be another hand's: only our own, or a new one in the background
  const free = pages.find((t: any) => t.targetId === have) ?? (apart() ? pages.find((t: any) => t.url === "about:blank") : undefined);
  const target: string = free?.targetId ?? (await call("Target.createTarget", { url: "about:blank", background: true })).targetId;
  const s = await attach(target);
  s.status = undefined;
  const r = await call("Page.navigate", { url }, s.id, 30_000).catch((e) => ({ errorText: String(e.message) }));
  return { tab: { target }, why: r.errorText ?? "" };
}
/** A window of its own for a page of Aide's (the practice form, first-run-window.ts), made behind what is in front. One that is
 *  open already is used again. Nothing is attached to it. */
export async function openWindow(url: string, mine: (url: string) => boolean): Promise<Tab> {
  await browser();
  const have = (await call("Target.getTargets")).targetInfos.find((t: any) => t.type === "page" && mine(t.url));
  return { target: have?.targetId ?? (await call("Target.createTarget", { url, newWindow: true, background: true })).targetId };
}
export async function placeWindow(tab: Tab, b: { x: number; y: number; w: number; h: number }) {
  const w = await call("Browser.getWindowForTarget", { targetId: tab.target });
  if (w.bounds?.windowState && w.bounds.windowState !== "normal") await call("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } });
  await call("Browser.setWindowBounds", { windowId: w.windowId, bounds: { left: b.x, top: b.y, width: b.w, height: b.h } });
}
export const closeWindow = (tab: Tab) => call("Target.closeTarget", { targetId: tab.target }).catch(() => {});

/** Is the tab still there (the user may have closed the window, or quit the browser)? */
export async function there(tab: Tab): Promise<boolean> {
  try { return (await call("Target.getTargets")).targetInfos.some((t: any) => t.targetId === tab.target); } catch { return false; }
}

/** One frame, ready for code: an isolated world, so the page's scripts can neither see nor change what runs there */
export type Frame = { sid: string; context: number; main: boolean; status?: number };
/** Every frame of the tab, and of the tabs it opened (a sign-in or an "Apply" link may open one), the newest first */
export async function frames(tab: Tab): Promise<Frame[]> {
  const out: Frame[] = [];
  for (const t of (await mine(tab)).reverse()) {
    if (provider(t.url)) { await detach(t.targetId); continue; }
    const top = await attach(t.targetId).catch(() => null);
    if (!top) continue;
    const group = [top];
    for (let i = 0; i < group.length; i++) group.push(...[...sessions.values()].filter((s) => s.parent === group[i].id));
    for (const s of group) {
      const tree = (await call("Page.getFrameTree", {}, s.id).catch(() => null))?.frameTree;
      const walk = async (n: any, main: boolean) => {
        const key = `${s.id}|${n.frame.id}|${n.frame.loaderId}`;
        let context = worlds.get(key);
        if (context === undefined) {
          context = (await call("Page.createIsolatedWorld", { frameId: n.frame.id, worldName: "aide-form" }, s.id).catch(() => null))?.executionContextId;
          if (context !== undefined) worlds.set(key, context);
        }
        if (context !== undefined) out.push({ sid: s.id, context, main, status: main ? s.status : undefined });
        for (const c of n.childFrames ?? []) await walk(c, false);
      };
      if (tree) await walk(tree, s === top);
    }
  }
  return out;
}

/** The guard is told a hand is at work in every frame: whatever sends is stopped. */
export async function arm(tab: Tab) { await each(tab, ARM_EXPR); }
/** The user's turn: keys work again (their mouse always did). */
export async function disarm(tab: Tab) { await each(tab, DISARM_EXPR); }
async function each(tab: Tab, expression: string) {
  await frames(tab);
  for (const s of sessions.values()) await call("Runtime.evaluate", { expression }, s.id).catch(() => {});
}
/** The window comes to the front, also when it was put away. VS_FORM_FRONT_LOG: the tests count the asks here */
export async function front(tab: Tab) {
  if (process.env.VS_FORM_FRONT_LOG) appendFileSync(process.env.VS_FORM_FRONT_LOG, `${tab.target}\n`);
  if (headless()) return;
  const w = await call("Browser.getWindowForTarget", { targetId: tab.target }).catch(() => null);
  if (w?.bounds?.windowState === "minimized") await call("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } }).catch(() => {});
  // a sign-in popup the site opened stays in front of its opener
  const last = (await mine(tab).catch(() => [])).find((t) => t.targetId !== tab.target && provider(t.url));
  await call("Target.activateTarget", { targetId: last?.targetId ?? tab.target }).catch(() => {});
  if (!sampleHome()) raiseChrome(usedPort);
}

/** A picture of the tab, for a place that cannot show the window itself (the sample walk): only without a window */
export async function shot(tab: Tab, file: string): Promise<boolean> {
  if (!headless()) return false;
  try {
    const s = await attach(tab.target), r = await call("Page.captureScreenshot", { format: "jpeg", quality: 70 }, s.id);
    writeFileSync(file, Buffer.from(r.data, "base64"));
    return true;
  } catch { return false; }
}

/** Lets go of the browser. Only a test's or the sample walk's own one is closed: the usual one holds other work. */
export async function closeBrowser() {
  if (apart()) try { if (portNow()) { conn ??= await dial(portNow()); await call("Browser.close", {}, undefined, 3000); } } catch {}
  try { conn?.ws.close(); } catch {}
  conn = null;
  sessions.clear(); worlds.clear(); addresses.clear();
  if (child && child.exitCode === null) {
    for (let i = 0; i < 30 && child.exitCode === null; i++) await sleep(100);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  child = null;
  if (apart()) rmSync(portFile(), { force: true });
}
