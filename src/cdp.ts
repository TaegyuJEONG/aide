// Handles automation Chrome tabs directly over CDP (no AI, fixed DOM actions: pressing buttons, entering text, marking).
// Can attach separately from the Stagehand connection (one tab can have several CDP clients).
import { L } from "./lang.mjs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { userChromeAllowed } from "./v2/ab.js";

const PORT = Number(process.env.VS_CDP_PORT ?? 9444);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** user: a tab in the user's everyday Chrome (their logins), reached through one shared browser connection. */
export type Target = { id: string; url: string; webSocketDebuggerUrl: string; user?: boolean };

// ---------- The user's everyday Chrome (logged-in profile) ----------
// Chrome 144+ lets a running browser accept a debugger when the user turns on
// chrome://inspect/#remote-debugging. It writes DevToolsActivePort (port + browser socket path) into the
// profile folder. Only that one browser socket is accepted (no /json, no per-tab sockets), and Chrome may
// ask the user to allow each new connection: so keep ONE connection open and reach tabs through sessions.
const USER_DIR = process.env.VS_USER_CHROME_DIR ?? join(homedir(), "Library/Application Support/Google/Chrome");
type UserConn = { ws: WebSocket; next: number; pending: Map<number, { res: (v: any) => void; rej: (e: Error) => void }>; sessions: Map<string, string> };
let uc: UserConn | null = null;
let ucOpening: Promise<UserConn> | null = null;

function userChrome(): Promise<UserConn> {
  if (uc && uc.ws.readyState === WebSocket.OPEN) return Promise.resolve(uc);
  if (ucOpening) return ucOpening;
  // not connected unless the user switched applications to their own Chrome (v2/ab.ts); tests name their own folder
  if (!process.env.VS_USER_CHROME_DIR && !userChromeAllowed()) return Promise.reject(new Error("user Chrome: not connected (Aide uses its own Chrome)"));
  ucOpening = new Promise<UserConn>((res, rej) => {
    let port = "", path = "";
    try { [port, path] = readFileSync(join(USER_DIR, "DevToolsActivePort"), "utf8").trim().split("\n"); }
    catch { return rej(new Error("user Chrome: remote debugging is off (chrome://inspect/#remote-debugging)")); }
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    const c: UserConn = { ws, next: 1, pending: new Map(), sessions: new Map() };
    // The first connection waits for the user to press Allow in Chrome.
    const timer = setTimeout(() => { try { ws.close(); } catch {} rej(new Error("user Chrome: no answer (Allow not pressed?)")); }, 45_000);
    ws.onopen = () => { clearTimeout(timer); uc = c; res(c); };
    ws.onmessage = (m) => {
      const r = JSON.parse(String(m.data));
      if (r.method === "Target.detachedFromTarget") { for (const [k, v] of c.sessions) if (v === r.params?.sessionId) c.sessions.delete(k); return; }
      const p = c.pending.get(r.id);
      if (!p) return;
      c.pending.delete(r.id);
      r.error ? p.rej(new Error(r.error.message)) : p.res(r.result);
    };
    ws.onerror = () => { clearTimeout(timer); rej(new Error("user Chrome: connection failed")); };
    ws.onclose = () => { if (uc === c) uc = null; for (const p of c.pending.values()) p.rej(new Error("user Chrome: connection closed")); c.pending.clear(); };
  }).finally(() => { ucOpening = null; });
  return ucOpening;
}

function ucCall(c: UserConn, method: string, params: any = {}, sessionId?: string, timeoutMs = 10_000): Promise<any> {
  return new Promise((res, rej) => {
    const id = c.next++;
    const timer = setTimeout(() => { c.pending.delete(id); rej(new Error(L("CDP 시간 초과", "Chrome took too long to answer"))); }, timeoutMs);
    c.pending.set(id, { res: (v) => (clearTimeout(timer), res(v)), rej: (e) => (clearTimeout(timer), rej(e)) });
    try { c.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
    catch (e: any) { clearTimeout(timer); c.pending.delete(id); rej(new Error(String(e?.message ?? e))); }
  });
}

async function userSession(c: UserConn, targetId: string): Promise<string> {
  let sid = c.sessions.get(targetId);
  if (!sid) { sid = (await ucCall(c, "Target.attachToTarget", { targetId, flatten: true })).sessionId as string; c.sessions.set(targetId, sid); }
  return sid;
}

/** One call in a user tab; a stale session (tab navigated to another process) is re-attached once. */
async function userCall(t: Target, method: string, params: any, timeoutMs: number): Promise<any> {
  const c = await userChrome();
  try { return await ucCall(c, method, params, await userSession(c, t.id), timeoutMs); }
  catch (e: any) {
    if (!/session.*not found|No session with given id/i.test(String(e?.message))) throw e;
    c.sessions.delete(t.id);
    return ucCall(c, method, params, await userSession(c, t.id), timeoutMs);
  }
}

/** Already connected to the user's Chrome (no Allow dialog will show on the next call). */
export const userChromeConnected = (): boolean => !!uc && uc.ws.readyState === WebSocket.OPEN;

/** Is the user's Chrome reachable? (false when remote debugging is off or Allow was refused) */
export async function userChromeReady(): Promise<boolean> {
  try { await userChrome(); return true; } catch { return false; }
}

/** Tabs of the user's everyday Chrome. */
export async function userTargets(): Promise<Target[]> {
  const c = await userChrome();
  const r = await ucCall(c, "Target.getTargets");
  return (r.targetInfos as any[]).filter((t) => t.type === "page").map((t) => ({ id: t.targetId, url: t.url, webSocketDebuggerUrl: "", user: true }));
}

export async function findUserTarget(match: (url: string) => boolean): Promise<Target | null> {
  try { return (await userTargets()).find((t) => match(t.url)) ?? null; } catch { return null; }
}

/** Open a tab in the user's Chrome (in front: they asked to apply there). */
export async function openUserTab(url: string): Promise<Target> {
  const c = await userChrome();
  const { targetId } = await ucCall(c, "Target.createTarget", { url });
  for (let i = 0; i < 20; i++) { const t = (await userTargets()).find((x) => x.id === targetId); if (t) return t; await wait(250); }
  throw new Error("tab did not appear");
}

export async function targets(): Promise<Target[]> {
  return ((await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as any[]).filter((t) => t.type === "page");
}

/** Finds a tab with a matching address. null if none. */
export async function findTarget(match: (url: string) => boolean): Promise<Target | null> {
  return (await targets()).find((t) => match(t.url)) ?? null;
}

/** Sends several CDP commands to one tab in order. */
export async function send(t: Target, calls: { method: string; params?: any }[], timeoutMs = 10_000): Promise<any[]> {
  if (t.user) {
    const out: any[] = [], end = Date.now() + timeoutMs;
    for (const c of calls) out.push(await userCall(t, c.method, c.params ?? {}, Math.max(1, end - Date.now())));
    return out;
  }
  return new Promise((res, rej) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const out: any[] = [];
    let i = 0;
    const timer = setTimeout(() => (ws.close(), rej(new Error(L("CDP 시간 초과", "Chrome took too long to answer")))), timeoutMs);
    const next = () => {
      if (i >= calls.length) return clearTimeout(timer), ws.close(), res(out);
      ws.send(JSON.stringify({ id: i + 1, ...calls[i] }));
    };
    ws.onopen = next;
    ws.onmessage = (m) => {
      const r = JSON.parse(String(m.data));
      if (r.id !== i + 1) return;
      if (r.error) return clearTimeout(timer), ws.close(), rej(new Error(r.error.message));
      out.push(r.result);
      i++;
      next();
    };
    ws.onerror = () => (clearTimeout(timer), rej(new Error(L("CDP 연결 실패", "Could not connect to Chrome"))));
  });
}

/** Evaluates an expression in the tab and returns the value (waits if it is a Promise). Page errors are thrown. */
export async function evaluate<T = any>(t: Target, expression: string): Promise<T> {
  const [r] = await send(t, [{ method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }]);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? L("페이지 오류", "page error"));
  return r.result?.value as T;
}

/** Waits until the condition becomes true (evaluates the expression repeatedly). */
export async function waitFor(t: Target, expression: string, timeoutMs = 10_000, everyMs = 200): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if (await evaluate(t, expression)) return true;
    } catch {}
    await wait(everyMs);
  }
  return false;
}

/** Enters text where the focus currently is. Line breaks are sent as Enter. */
export async function typeText(t: Target, text: string) {
  const calls: { method: string; params?: any }[] = [];
  text.split("\n").forEach((line, i) => {
    if (i > 0) {
      calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } });
      calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 } });
    }
    if (line) calls.push({ method: "Input.insertText", params: { text: line } });
  });
  await send(t, calls);
}

/** Presses like a real click inside the page (apps like Gmail watch mousedown/mouseup). el is a page expression. */
export const CLICK_JS = (el: string) =>
  `(() => { const el = ${el}; if (!el) return false; el.scrollIntoView({ block: "center" }); for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); return true; })()`;

/** Opens a tab without bringing the window forward: if there is a matching tab, only changes the address in that tab, otherwise creates a new tab in the background.
 *  (Making a tab "active" brings the hidden Chrome back. Sound still plays in a background tab.) */
export async function openInBackground(url: string, match: (u: string) => boolean) {
  const t = await findTarget(match);
  if (t) return void (await send(t, [{ method: "Page.navigate", params: { url } }]));
  const ver = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  await send({ id: "browser", url: "", webSocketDebuggerUrl: ver.webSocketDebuggerUrl }, [{ method: "Target.createTarget", params: { url, background: true } }]);
}

// ---------- Aide's hand: so the person watching can tell "what Aide is pressing right now" ----------
// Shows a small pointer on top of the page, moves it to the button, then shows it pressing. The position is kept in sessionStorage
// so it carries on moving even when the page changes. The screen operations are still the fixed DOM actions (no AI), this is only for show.
/** Aide's black cursor: whatever Aide presses, this cursor goes there first and presses it (the user sees what Aide is pressing).
 *  window.__aidePoint(el, ms) — moves to the center of el (scrolls if off screen), shows the pressing motion, then finishes. The caller does the click.
 *  Every click path (fill.js, aide.click in tab_run, next step, the apply button, pressing again with a real click) uses this one. */
export const POINTER_INSTALL = `
if (!window.__aidePoint) window.__aidePoint = async (el, ms = 420) => {
  if (!el || !el.getBoundingClientRect) return;
  let p = document.getElementById("aide-pointer");
  if (!p) {
    p = document.createElement("div");
    p.id = "aide-pointer";
    p.style.cssText = "position:fixed;z-index:2147483647;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;pointer-events:none;" +
      "background:rgba(20,20,20,.88);box-shadow:0 0 0 3px rgba(255,255,255,.9),0 6px 18px rgba(0,0,0,.35);" +
      "transition:left .4s cubic-bezier(.3,.7,.2,1),top .4s cubic-bezier(.3,.7,.2,1),transform .15s ease,opacity .3s;opacity:0";
    let last = null; try { last = JSON.parse(sessionStorage.getItem("aide-pointer") || "null"); } catch (e) {}
    last = last || { x: innerWidth * 0.82, y: innerHeight * 0.2 };
    p.style.left = last.x + "px"; p.style.top = last.y + "px";
    document.documentElement.appendChild(p);
    p.getBoundingClientRect(); p.style.opacity = "1";
  }
  const nap = (t) => new Promise((r) => setTimeout(r, t));
  let r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) { el.scrollIntoView({ block: "center" }); await nap(120); r = el.getBoundingClientRect(); }
  const x = r.left + Math.min(r.width, 400) / 2, y = r.top + Math.min(r.height, 120) / 2;
  p.style.left = x + "px"; p.style.top = y + "px";
  try { sessionStorage.setItem("aide-pointer", JSON.stringify({ x, y })); } catch (e) {}
  await nap(ms);
  p.style.transform = "scale(.7)"; await nap(120); p.style.transform = "scale(1)";
};
`;

export const POINTER_SETUP = `${POINTER_INSTALL}
  let p = document.getElementById("aide-pointer");
  if (!p) {
    p = document.createElement("div");
    p.id = "aide-pointer";
    p.style.cssText = "position:fixed;z-index:2147483647;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;pointer-events:none;" +
      "background:rgba(20,20,20,.88);box-shadow:0 0 0 3px rgba(255,255,255,.9),0 6px 18px rgba(0,0,0,.35);" +
      "transition:left .55s cubic-bezier(.3,.7,.2,1),top .55s cubic-bezier(.3,.7,.2,1),transform .15s ease,opacity .3s;opacity:0";
    const last = JSON.parse(sessionStorage.getItem("aide-pointer") || "null") || { x: innerWidth * 0.82, y: innerHeight * 0.2 };
    p.style.left = last.x + "px"; p.style.top = last.y + "px";
    document.documentElement.appendChild(p);
    p.getBoundingClientRect(); p.style.opacity = "1";
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const moveTo = async (x, y) => { p.style.left = x + "px"; p.style.top = y + "px"; sessionStorage.setItem("aide-pointer", JSON.stringify({ x, y })); await sleep(600); };
`;

/** Moves the pointer to el (a page expression) and presses. mode "events" is mousedown/up/click (Gmail), "click" is el.click() (ordinary buttons and forms). */
export async function aideClick(t: Target, el: string, mode: "events" | "click" = "events"): Promise<boolean> {
  return evaluate<boolean>(
    t,
    `(async () => { ${POINTER_SETUP}
      const el = ${el}; if (!el) return false;
      el.scrollIntoView({ block: "center", behavior: "smooth" }); await sleep(350);
      const r = el.getBoundingClientRect();
      await moveTo(r.left + r.width / 2, r.top + r.height / 2);
      p.style.transform = "scale(.7)"; await sleep(140); p.style.transform = "scale(1)";
      if (${JSON.stringify(mode)} === "click") el.click();
      else for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      return true; })()`,
  );
}

/** Only moves the pointer to el and points at it (e.g. a sentence that was found). */
export async function aidePoint(t: Target, el: string): Promise<boolean> {
  return evaluate<boolean>(
    t,
    `(async () => { ${POINTER_SETUP}
      const el = ${el}; if (!el) return false;
      const r = el.getBoundingClientRect();
      await moveTo(Math.max(16, r.left - 18), r.top + Math.min(r.height, 24) / 2);
      return true; })()`,
  );
}

/** Enters text slowly word by word, the way a person types (so the person watching can see the text being written). */
export async function typeSlowly(t: Target, text: string, perWordMs = 45) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) await typeText(t, "\n");
    const words = lines[i].split(/(?<= )/);
    for (const w of words) {
      await send(t, [{ method: "Input.insertText", params: { text: w } }]);
      await wait(perWordMs);
    }
  }
}

/** Brings the tab to the very front (a hidden Chrome also appears). Used for actions that only work when on screen in front. */
export async function activate(t: Target) {
  if (t.user) return void (await ucCall(await userChrome(), "Target.activateTarget", { targetId: t.id }));
  const ver = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  await send({ id: "browser", url: "", webSocketDebuggerUrl: ver.webSocketDebuggerUrl }, [{ method: "Target.activateTarget", params: { targetId: t.id } }]);
}

/** Real mouse click (CDP input). Used when the page ignores synthetic clicks (e.g. Gmail "delete forever"). */
export async function trustedClick(t: Target, el: string): Promise<boolean> {
  const r = await evaluate<{ x: number; y: number } | null>(
    t,
    // The black cursor first moves to the spot and shows a pressing motion, then the real click lands on the same spot
    `(async () => { ${POINTER_INSTALL} const e = ${el}; if (!e) return null; e.scrollIntoView({ block: "center" }); await window.__aidePoint(e); const b = e.getBoundingClientRect(); return { x: b.left + Math.min(b.width, 400) / 2, y: b.top + Math.min(b.height, 120) / 2 }; })()`,
  );
  if (!r) return false;
  await send(t, [
    { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: r.x, y: r.y } },
    { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 } },
    { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 } },
  ]);
  return true;
}

// ---------- For tricky screens like application forms: attaching files, real keyboard input ----------

/** Puts a file directly into a file field (input[type=file], may be hidden). Does not open the file picker (Chrome won't open the picker for a click from code, and even if it did, it is a Mac window outside the web). */
export async function setFiles(t: Target, el: string, files: string[]): Promise<boolean> {
  // The objectId pointing to an element is valid only within that connection: find and insert on a single connection
  const viaUser = async (): Promise<boolean> => {
    const r = await userCall(t, "Runtime.evaluate", { expression: el }, 15_000);
    const objectId = r?.result?.objectId;
    if (!objectId || r?.result?.subtype === "null") return false;
    try { await userCall(t, "DOM.setFileInputFiles", { files, objectId }, 15_000); return true; } catch { return false; }
  };
  return (t.user ? viaUser() : new Promise<boolean>((res, rej) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const timer = setTimeout(() => (ws.close(), rej(new Error(L("CDP 시간 초과", "Chrome took too long to answer")))), 15_000);
    const done = (v: boolean) => (clearTimeout(timer), ws.close(), res(v));
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: el } }));
    ws.onmessage = (m) => {
      const r = JSON.parse(String(m.data));
      if (r.id === 1) {
        const objectId = r.result?.result?.objectId;
        if (!objectId || r.result?.result?.subtype === "null") return done(false);
        ws.send(JSON.stringify({ id: 2, method: "DOM.setFileInputFiles", params: { files, objectId } }));
      } else if (r.id === 2) {
        if (r.error) return done(false);
        done(true);
      }
    };
    ws.onerror = () => (clearTimeout(timer), rej(new Error(L("CDP 연결 실패", "Could not connect to Chrome"))));
  })).then(async (ok) => {
    // Tell the page the file was added (frameworks wait for change)
    if (ok) await evaluate(t, `(() => { const e = ${el}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`).catch(() => {});
    return ok as boolean;
  });
}

/** Types like a real keyboard (for fields that ignore text insertion, like Workday date fields). With clear, selects all and deletes first. Long text is inserted all at once. */
export async function trustedType(t: Target, text: string, opts: { clear?: boolean; enter?: boolean } = {}) {
  const calls: { method: string; params?: any }[] = [];
  if (opts.clear) {
    calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] } });
    calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4 } });
    calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 } });
    calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 } });
  }
  if (text.length > 40 || /\n/.test(text)) {
    text.split("\n").forEach((line, i) => {
      if (i > 0) calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } }, { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 } });
      if (line) calls.push({ method: "Input.insertText", params: { text: line } });
    });
  } else {
    for (const ch of text) {
      // For anything other than letters and digits ('.', '@', '-', etc.), the key code gets misread ('.' is 46, which is Delete): insert it like a paste
      if (!/[A-Za-z0-9 ]/.test(ch)) {
        calls.push({ method: "Input.insertText", params: { text: ch } });
        continue;
      }
      const digit = /\d/.test(ch);
      const base = { key: ch, code: digit ? `Digit${ch}` : undefined, windowsVirtualKeyCode: digit ? 48 + Number(ch) : ch.toUpperCase().charCodeAt(0) };
      calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", text: ch, ...base } }, { method: "Input.dispatchKeyEvent", params: { type: "keyUp", ...base } });
    }
  }
  if (opts.enter) calls.push({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } }, { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 } });
  if (calls.length) await send(t, calls, 20_000);
}

/** A new tab that does not take focus or raise the window (Target.createTarget background). Returns the tab. */
export async function newBackgroundTab(url: string, newWindow = false): Promise<Target> {
  const ver: any = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
  const id: string = await new Promise((res, rej) => {
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url, background: true, newWindow } }));
    ws.onmessage = (m) => { const r = JSON.parse(String(m.data)); if (r.id === 1) { ws.close(); r.result ? res(r.result.targetId) : rej(new Error(JSON.stringify(r.error))); } };
    ws.onerror = () => rej(new Error("browser CDP"));
  });
  for (let i = 0; i < 20; i++) { const t = (await targets()).find((x) => x.id === id); if (t) return t; await wait(250); }
  throw new Error("tab did not appear");
}
/** Like newBackgroundTab, but when every window is closed ("no browser is open") open one in the background first. */
export async function openTabSafe(url: string): Promise<Target> {
  try { return await newBackgroundTab(url); }
  catch (e: any) {
    if (!/no browser is open/i.test(String(e?.message))) throw e;
    await ensureAnchor();
    return newBackgroundTab(url);
  }
}
/** Keep one blank tab open so closing work tabs never leaves Chrome without a window (reopening the profile
 *  over and over makes Chrome show "Something went wrong when opening your profile"). Only one process creates it. */
export async function ensureAnchor(): Promise<void> {
  const ANCHOR = "about:blank#aide-anchor";
  if ((await targets()).some((t) => t.url === ANCHOR)) return;
  const { mkdirSync, rmdirSync, statSync } = await import("node:fs");
  const lock = "/tmp/aide-anchor.lock";
  try { if (Date.now() - statSync(lock).mtimeMs > 30_000) rmdirSync(lock); } catch {}
  try { mkdirSync(lock); } catch { for (let i = 0; i < 40; i++) { await wait(250); if ((await targets()).some((t) => t.url === ANCHOR)) return; } return; }
  try {
    const any = (await targets()).length > 0;
    await newBackgroundTab(ANCHOR, !any);
  } finally { try { rmdirSync(lock); } catch {} }
}
