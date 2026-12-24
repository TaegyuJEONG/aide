// 자동화 Chrome 탭을 CDP로 직접 다룬다 (AI 없이, 정해진 DOM 동작: 버튼 누르기, 글 넣기, 표시하기).
// Stagehand 연결과 따로 붙어도 된다 (한 탭에 CDP 손님 여럿 가능).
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

/** 주소가 맞는 탭을 찾는다. 없으면 null. */
export async function findTarget(match: (url: string) => boolean): Promise<Target | null> {
  return (await targets()).find((t) => match(t.url)) ?? null;
}

/** 한 탭에 CDP 명령 여러 개를 차례로 보낸다. */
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

/** 탭에서 식을 계산해 값을 돌려준다 (Promise면 기다린다). 페이지 오류는 throw. */
export async function evaluate<T = any>(t: Target, expression: string): Promise<T> {
  const [r] = await send(t, [{ method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }]);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? L("페이지 오류", "page error"));
  return r.result?.value as T;
}

/** 조건이 참이 될 때까지 기다린다 (식을 반복 계산). */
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

/** 지금 포커스된 곳에 글을 넣는다. 줄바꿈은 Enter로. */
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

/** 페이지 안에서 진짜 클릭처럼 누른다 (Gmail 같은 앱은 mousedown/mouseup을 본다). el은 페이지 식. */
export const CLICK_JS = (el: string) =>
  `(() => { const el = ${el}; if (!el) return false; el.scrollIntoView({ block: "center" }); for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); return true; })()`;

/** 창을 앞으로 꺼내지 않고 탭을 연다: 맞는 탭이 있으면 그 탭에서 주소만 바꾸고, 없으면 뒤에서 새 탭을 만든다.
 *  (탭을 "활성"으로 만들면 숨겨 둔 Chrome이 다시 나타난다. 뒤쪽 탭에서도 소리는 재생된다.) */
export async function openInBackground(url: string, match: (u: string) => boolean) {
  const t = await findTarget(match);
  if (t) return void (await send(t, [{ method: "Page.navigate", params: { url } }]));
  const ver = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  await send({ id: "browser", url: "", webSocketDebuggerUrl: ver.webSocketDebuggerUrl }, [{ method: "Target.createTarget", params: { url, background: true } }]);
}

// ---------- 에이드의 손: 보는 사람이 "에이드가 지금 무엇을 누르는지" 알 수 있게 ----------
// 페이지 위에 작은 포인터를 띄워 버튼까지 움직인 뒤 눌러 보인다. 위치는 sessionStorage에 남겨
// 페이지가 바뀌어도 이어서 움직인다. 화면 조작은 정해진 DOM 동작 그대로(AI 없음), 보이기만 할 뿐.
/** 에이드의 검은 커서: 에이드가 누르는 것은 무엇이든 이 커서가 먼저 가서 누른다 (사용자가 에이드가 뭘 누르는지 본다).
 *  window.__aidePoint(el, ms) — el 가운데로 옮기고(화면 밖이면 스크롤), 누르는 모양까지 보여 준 뒤 끝난다. 클릭은 부른 쪽이 한다.
 *  모든 클릭 길(fill.js, tab_run의 aide.click, 다음 단계, 지원 버튼, 진짜 클릭 다시 누르기)이 이 하나를 쓴다. */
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

/** 포인터를 el(페이지 식)로 움직여 누른다. mode "events"는 mousedown/up/click(Gmail), "click"은 el.click()(일반 버튼·폼). */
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

/** 포인터를 el로 옮겨 가리키기만 한다 (예: 찾은 문장). */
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

/** 사람이 쓰는 것처럼 낱말 단위로 천천히 넣는다 (보는 사람이 글이 써지는 걸 볼 수 있게). */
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

/** 탭을 맨 앞으로 (숨긴 Chrome도 나타난다). 화면 앞에 있어야만 되는 동작에 쓴다. */
export async function activate(t: Target) {
  if (t.user) return void (await ucCall(await userChrome(), "Target.activateTarget", { targetId: t.id }));
  const ver = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  await send({ id: "browser", url: "", webSocketDebuggerUrl: ver.webSocketDebuggerUrl }, [{ method: "Target.activateTarget", params: { targetId: t.id } }]);
}

/** 진짜 마우스 클릭 (CDP 입력). 페이지가 합성 클릭을 무시할 때 쓴다 (예: Gmail "delete forever"). */
export async function trustedClick(t: Target, el: string): Promise<boolean> {
  const r = await evaluate<{ x: number; y: number } | null>(
    t,
    // 검은 커서가 먼저 그 자리로 가서 누르는 모양을 보인 뒤, 진짜 클릭이 같은 자리에 떨어진다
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

// ---------- 지원서처럼 까다로운 화면용: 파일 넣기, 진짜 키보드 입력 ----------

/** 파일 칸(input[type=file], 숨어 있어도 됨)에 파일을 바로 넣는다. 파일 선택창을 열지 않는다 (Chrome은 코드 클릭으로는 선택창을 안 열어 주고, 열려도 웹 밖의 맥 창이다). */
export async function setFiles(t: Target, el: string, files: string[]): Promise<boolean> {
  // 요소를 가리키는 objectId는 그 연결 안에서만 유효하다: 찾기와 넣기를 한 연결에서 한다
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
    // 파일을 넣었다고 페이지에 알린다 (프레임워크가 change를 기다린다)
    if (ok) await evaluate(t, `(() => { const e = ${el}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`).catch(() => {});
    return ok as boolean;
  });
}

/** 진짜 키보드처럼 친다 (Workday 날짜 칸처럼 글자 넣기를 무시하는 칸용). clear면 먼저 전체 선택 후 지운다. 긴 글은 한 번에 넣는다. */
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
      // 글자·숫자가 아닌 것('.', '@', '-' 등)은 키 코드가 엉뚱하게 읽힌다 ('.'의 46은 Delete): 붙여넣기처럼 넣는다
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
