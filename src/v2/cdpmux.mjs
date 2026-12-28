// Aide's one connection to Chrome, shared by every hand (2026-12-03).
//
// Why: Chrome asks "Allow remote debugging?" for EVERY new connection to the user's own browser (2026-12-02), so Aide
// holds exactly one. Several Application Writers fill several forms at once, each with its own agent-browser session
// (a "hand") pinned to its own tab. Each hand connects here, not to Chrome: ws://127.0.0.1:<port>/devtools/browser/<hand>.
// This process keeps the single upstream connection and gives each hand a view of its own tabs only.
//
// The user's screen is theirs (the user, 2026-12-03: no stolen mouse, nothing popping up):
// - Target.activateTarget and Page.bringToFront from a hand are answered without being sent.
// - Target.createTarget always opens in the background.
// - In a hand's tabs, links and window.open that would open a new tab open in the same tab (measured: a target=_blank
//   click in a background tab brought Chrome to the front and switched the user's tab).
// - Only Aide itself raises a tab, through POST /mux/activate (the user pressed "Open and view").
//
// Run: node src/v2/cdpmux.mjs   (AIDE_AB_CDP=9444 for Aide's own Chrome; default the user's Chrome via DevToolsActivePort)
// The application is never sent by a hand: the send guard below (sendguard.mjs) is in every document of a hand's tab.
// Control (HTTP on the same port): GET /mux/status, GET /mux/targets, GET /mux/blocked?hand=, POST /mux/create?url=&hand=, POST /mux/hand?name=&target=,
// POST /mux/drop?hand=, POST /mux/activate?target=, POST /mux/eval?target= (body: expression)
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { guardSource, marksOf, ARM_EXPR, DISARM_EXPR, GUARD_V, HAND_TWIST } from "./sendguard.mjs";
import { pointerExpr, GLIDE_MS } from "./handpointer.mjs";

const PORT = Number(process.env.AIDE_MUX_PORT ?? 9560);
const CDP = process.env.AIDE_AB_CDP ?? "";
const HOME = process.env.AIDE_HOME ?? join(homedir(), ".aide");
const STATE = process.env.AIDE_MUX_STATE ?? join(HOME, "work", `mux-${PORT}.json`);
const LOG = process.env.AIDE_MUX_LOG ?? join(HOME, "logs", `mux-${PORT}.log`);
mkdirSync(join(HOME, "work"), { recursive: true }); mkdirSync(join(HOME, "logs"), { recursive: true });
const log = (s) => { try { appendFileSync(LOG, `${new Date().toISOString()} ${s}\n`); } catch {} };

/** Same-tab instead of a new tab, in every document of a hand's tabs. */
export const NO_NEW_TAB = `(() => { if (window.__aideNoNewTab) return; window.__aideNoNewTab = 1;
  const self = (t) => !t || /^_(self|top|parent)$/i.test(t);
  window.open = function (u) { try { if (u) location.href = new URL(String(u), location.href).href; } catch (e) {} return window; };
  document.addEventListener("click", (e) => { const a = e.target && e.target.closest && e.target.closest("a[target]"); if (a && !self(a.target)) a.target = "_self"; }, true);
  document.addEventListener("submit", (e) => { const f = e.target; if (f && f.target && !self(f.target)) f.target = "_self"; }, true);
})();`;

async function upstreamUrl() {
  if (CDP) return (await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json()).webSocketDebuggerUrl;
  if (process.env.AIDE_MUX_UPSTREAM) return process.env.AIDE_MUX_UPSTREAM; // read by Aide (launchd-run processes may not read Chrome's folder)
  const [port, path] = readFileSync(join(homedir(), "Library/Application Support/Google/Chrome/DevToolsActivePort"), "utf8").split("\n");
  if (!port || !path) throw new Error("Chrome's remote debugging is off (chrome://inspect/#remote-debugging)");
  return `ws://127.0.0.1:${port.trim()}${path.trim()}`;
}

// ---- upstream -----------------------------------------------------------------------------------------------------
const up = new WebSocket(await upstreamUrl().catch((e) => { log(`no upstream: ${e.message}`); process.exit(2); }), { perMessageDeflate: false, maxPayload: 512 << 20 });
let nextId = 1;
/** upstream id -> { client, id } for a hand's call, or { resolve } for the mux's own call */
const pending = new Map();
const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject, method });
  up.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
});

/** every target Chrome told us about: targetId -> targetInfo */
const targets = new Map();
/** hand name -> { targets: Set<targetId>, give: targetId | null (handed out for the session's first createTarget) } */
const hands = new Map();
/** upstream sessionId -> client */
const owner = new Map();
/** targetId -> client waiting for its attach */
const attaching = new Map();
const clients = new Set();
/** upstream sessionId -> the page it is attached to (a hand's last command there marks that page its active tab) */
const sessTarget = new Map();

const handOf = (name) => { let h = hands.get(name); if (!h) { h = { targets: new Set(), give: null }; hands.set(name, h); } return h; };
const whoHas = (targetId) => [...hands.entries()].find(([, h]) => h.targets.has(targetId))?.[0];
const send = (c, o) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); };

function onTargetEvent(m) {
  const info = m.params?.targetInfo;
  if (m.method === "Target.targetCreated" || m.method === "Target.targetInfoChanged") {
    targets.set(info.targetId, info);
    // a tab opened by a hand's tab belongs to that hand (NO_NEW_TAB should have kept it in the same tab: logged)
    if (m.method === "Target.targetCreated" && info.openerId && whoHas(info.openerId) && !whoHas(info.targetId)) {
      const name = whoHas(info.openerId); handOf(name).targets.add(info.targetId);
      if (guarded.has(info.openerId)) guarded.add(info.targetId); // a tab an application's tab opened is an application's tab
      log(`hand ${name}: its tab opened a new one (${info.type} ${String(info.url).slice(0, 80)})`);
    }
  }
  const id = info?.targetId ?? m.params?.targetId;
  for (const c of clients) if (c.discover && handOf(c.hand).targets.has(id)) send(c, m);
  if (m.method === "Target.targetDestroyed") { targets.delete(id); for (const h of hands.values()) h.targets.delete(id); }
}

up.on("message", (raw) => {
  const m = JSON.parse(String(raw));
  if (m.id !== undefined) {
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id);
    if (p.resolve) return m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    if (p.after && !m.error) p.after(m.result);
    return send(p.client, m.error ? { id: p.id, error: m.error, ...(p.sessionId ? { sessionId: p.sessionId } : {}) } : { id: p.id, result: m.result, ...(p.sessionId ? { sessionId: p.sessionId } : {}) });
  }
  if (m.sessionId) { // an event inside an attached session
    const c = owner.get(m.sessionId);
    if (m.method === "Runtime.bindingCalled" && m.params?.name === "__aideBlocked") { if (c) blockedBy(c.hand, m.params.payload); return; } // the guard's report: Aide's, not the hand's
    if (process.env.AIDE_MUX_TRACE && /^Target\./.test(m.method)) log(`event ${m.method} in ${m.sessionId.slice(0, 6)} owner=${c?.hand} ${m.params?.targetInfo?.type ?? ""}`);
    if (m.method === "Target.attachedToTarget" && c) { // an iframe or worker of a hand's tab: the guard goes in before it runs
      owner.set(m.params.sessionId, c);
      if (inGuarded.has(m.sessionId)) { inGuarded.add(m.params.sessionId); if (/^(iframe|page)$/.test(m.params.targetInfo?.type ?? "")) guardSession(m.params.sessionId, true); }
    }
    if (m.method === "Target.detachedFromTarget") { owner.delete(m.params?.sessionId); armedAt.delete(m.params?.sessionId); inGuarded.delete(m.params?.sessionId); }
    if (m.method === "Runtime.executionContextCreated" || m.method === "Runtime.executionContextsCleared") armedAt.delete(m.sessionId); // a new document starts unarmed: the next command arms it
    if (c) send(c, m);
    return;
  }
  if (/^Target\.target(Created|InfoChanged|Destroyed)$/.test(m.method)) return onTargetEvent(m);
  if (m.method === "Target.attachedToTarget") {
    const tid = m.params.targetInfo?.targetId;
    const c = attaching.get(tid) ?? [...clients].find((x) => handOf(x.hand).targets.has(tid));
    attaching.delete(tid);
    if (tid) sessTarget.set(m.params.sessionId, tid);
    if (c) { owner.set(m.params.sessionId, c); c.sessions.add(m.params.sessionId); send(c, m); }
    return;
  }
  if (m.method === "Target.detachedFromTarget") {
    const c = owner.get(m.params.sessionId); owner.delete(m.params.sessionId); sessTarget.delete(m.params.sessionId);
    if (c) { c.sessions.delete(m.params.sessionId); send(c, m); }
  }
});
up.on("close", () => { log("upstream closed: exit"); process.exit(0); });
up.on("error", (e) => { log(`upstream error: ${e.message}`); process.exit(2); });
await new Promise((r, j) => { up.once("open", r); up.once("error", j); });
await call("Target.setDiscoverTargets", { discover: true });
for (const t of (await call("Target.getTargets")).targetInfos) targets.set(t.targetId, t);
log(`upstream open (${CDP ? `port ${CDP}` : "user's Chrome"}), ${targets.size} targets`);

// ---- one hand's call ------------------------------------------------------------------------------------------------
function forward(c, m, extra = {}) {
  const id = nextId++;
  pending.set(id, { client: c, id: m.id, sessionId: m.sessionId, ...extra });
  up.send(JSON.stringify({ ...m, id, ...(extra.params ? { params: extra.params } : {}) }));
}
const answer = (c, m, result) => send(c, { id: m.id, result, ...(m.sessionId ? { sessionId: m.sessionId } : {}) });
const refuse = (c, m, message) => send(c, { id: m.id, error: { code: -32000, message }, ...(m.sessionId ? { sessionId: m.sessionId } : {}) });

// ---- the send guard (2026-12-07, sendguard.mjs): Aide's hand never sends the application ------------------------------
// Every document of a hand's tab (its frames too, as the hand attaches them) gets the guard before its own scripts run. Each
// command of a hand arms the guard in all of that hand's sessions first (Input.* waits for it), so a press, an Enter or a
// script that sends is stopped while the hand works. Aide's own looks (/mux/eval) do not arm: the user's press right after
// one must go through. AIDE_MUX_GUARD=0 turns it off (only to measure what it costs).
const GUARD = process.env.AIDE_MUX_GUARD !== "0";
function marks() {
  for (const p of [join(HOME, "projects/jobsearch/shared/profile.json"), join(HOME, "profile.json")]) {
    try { return marksOf(JSON.parse(readFileSync(p, "utf8")).identity ?? {}); } catch {}
  }
  return []; // no profile: the guard fails closed (every send-like control counts as sending)
}
/** application tabs: opened by Aide for a Writer's hand (the create call with a hand name, a Writer hand's own new tab, a tab
 *  one of them opened). The user's own tabs never get the guard, even when look (a hand of its own, given a tab by name)
 *  reads one. */
const guarded = new Set();
/** sessions inside an application tab (its page and its frames) */
const inGuarded = new Set();
function guardSession(sessionId, frame = false) {
  if (!GUARD) return;
  if (frame) call("Page.enable", {}, sessionId).catch(() => {}); // a frame's session: the script is not put in without it (measured 2026-12-07)
  call("Runtime.addBinding", { name: "__aideBlocked" }, sessionId).catch(() => {});
  call("Page.addScriptToEvaluateOnNewDocument", { source: guardSource(marks()), runImmediately: true }, sessionId).catch((e) => log(`guard not put in ${sessionId}: ${e.message}`));
}
/** sessionId -> when it was last armed */
const armedAt = new Map();
const ARM_EVERY = 1000;
function arm(c) {
  if (!GUARD || !handOf(c.hand).writer) return Promise.resolve(); // only a Writer's hand arms it: look reads for the user
  const t = Date.now(), all = [];
  for (const [s, o] of owner) if (o === c && inGuarded.has(s) && !(t - (armedAt.get(s) ?? 0) < ARM_EVERY)) {
    armedAt.set(s, t);
    all.push(call("Runtime.evaluate", { expression: ARM_EXPR, returnByValue: true }, s).catch(() => {}));
  }
  return all.length ? Promise.race([Promise.all(all), new Promise((r) => setTimeout(r, 400))]) : Promise.resolve();
}
/** what the guard stopped, per hand, until bin/ab takes it (GET /mux/blocked) */
const blocked = new Map();
function blockedBy(hand, payload) {
  let n; try { n = JSON.parse(payload); } catch { n = { why: "?", what: String(payload).slice(0, 80) }; }
  const l = blocked.get(hand) ?? []; l.push(n); blocked.set(hand, l.slice(-20));
  log(`hand ${hand}: guard stopped ${n.why} "${n.what}"`);
}
// a hand's script that makes its own request (fetch, XHR, beacon) could send the application without any press: refused
const NET = /\bfetch\s*\(|XMLHttpRequest|sendBeacon|new\s+WebSocket|\$\.(ajax|post)\s*\(|\baxios\b/;
const ACTS = /^(Input\.|Runtime\.(evaluate|callFunctionOn|runScript|compileScript)$|Debugger\.(evaluateOnCallFrame|setScriptSource)$|Page\.(addScriptToEvaluateOnNewDocument|navigate)$)/;
const codeOf = (m) => [m.params?.expression, m.params?.functionDeclaration, m.params?.source, m.params?.scriptSource, /^javascript:/i.test(String(m.params?.url ?? "")) ? m.params.url : ""].filter(Boolean).join("\n");

// ---- Aide's cursor (2026-12-07, D47, handpointer.mjs): a Writer's hand presses where the user can see it ------------------
// Before a Writer's mouse move or press reaches an application tab, Aide's cursor is drawn there. Only in a tab the user
// sees: it glides there first (the move waits GLIDE_MS), then the press shows. A background tab draws nothing and does not
// wait. It runs after the guard is armed and never changes what the hand sends. AIDE_MUX_POINTER=0 turns it off.
const POINT = process.env.AIDE_MUX_POINTER !== "0";
const shown = new Map(); // hand -> { glide, here, hidden } counts (GET /mux/status: tests)
function pointed(c, m) {
  const p = m.params ?? {};
  if (!POINT || m.method !== "Input.dispatchMouseEvent" || !/^mouse(Moved|Pressed)$/.test(p.type ?? "") || !handOf(c.hand).writer || !inGuarded.has(m.sessionId)) return Promise.resolve();
  const drawn = call("Runtime.evaluate", { expression: pointerExpr(p.x, p.y, p.type === "mousePressed"), returnByValue: true }, m.sessionId)
    .then((r) => { const v = r?.result?.value ?? "hidden"; const n = shown.get(c.hand) ?? { glide: 0, here: 0, hidden: 0 }; n[v] = (n[v] ?? 0) + 1; shown.set(c.hand, n); return v; })
    .then((v) => (v === "glide" ? new Promise((r) => setTimeout(r, GLIDE_MS)) : null), () => null);
  return Promise.race([drawn, new Promise((r) => setTimeout(r, GLIDE_MS + 400))]); // never holds a hand up for long
}

const TRACE = process.env.AIDE_MUX_TRACE; // a file: every call of a hand, one line each (tests)
function fromHand(c, m) {
  // every mouse event of a hand carries the stamp, whatever the hand asked: the page's guard lets only an unstamped (the
  // user's real) mouse press send (sendguard.mjs HAND_TWIST)
  if (m.method === "Input.dispatchMouseEvent") m = { ...m, params: { ...(m.params ?? {}), twist: HAND_TWIST, tiltX: 0, tiltY: 0 } };
  if (TRACE) try { appendFileSync(TRACE, `${Date.now()} ${c.hand} ${m.sessionId ? "s" : "b"} ${m.method} ${JSON.stringify(m.params ?? {}).slice(0, 160)}\n`); } catch {}
  const h = handOf(c.hand);
  // the user's screen is theirs: a hand never raises a tab or the window
  if (m.method === "Target.activateTarget" || m.method === "Page.bringToFront") return answer(c, m, {});
  if (/^Browser\.(close|crash|crashGpuProcess|setWindowBounds|resetPermissions|grantPermissions)$/.test(m.method)) return refuse(c, m, `aide mux: ${m.method} is not allowed`);
  if (m.sessionId) {
    if (owner.get(m.sessionId) !== c) return refuse(c, m, "aide mux: not this hand's session");
    if (ACTS.test(m.method) && sessTarget.has(m.sessionId)) h.active = sessTarget.get(m.sessionId); // the tab it works in now (ab.ts handTab)
    if (GUARD && ACTS.test(m.method)) {
      if (NET.test(codeOf(m))) { log(`hand ${c.hand}: refused a script with its own request`); return refuse(c, m, "aide mux: REFUSED: a hand's script does not make its own requests (fetch, XHR, beacon): that could send the application. Fill the fields and press buttons; the user sends."); }
      const armed = arm(c);
      if (/^Input\./.test(m.method)) return armed.then(() => pointed(c, m)).then(() => forward(c, m)); // a press waits for the arm (and Aide's cursor); the queue keeps the order
    }
    if (m.method === "Page.enable") { // every document in a hand's tab opens links in the same tab
      forward(c, m, { after: () => { call("Page.addScriptToEvaluateOnNewDocument", { source: NO_NEW_TAB, runImmediately: true }, m.sessionId).catch(() => {}); } });
      return;
    }
    if (m.method === "Target.createTarget") return refuse(c, m, "aide mux: createTarget inside a session");
    if (m.method === "Input.dispatchMouseEvent") return pointed(c, m).then(() => forward(c, m)); // the guard off: the cursor still shows
    return forward(c, m);
  }
  switch (m.method) {
    case "Target.setDiscoverTargets":
      c.discover = !!m.params?.discover;
      answer(c, m, {});
      if (c.discover) for (const id of h.targets) { const info = targets.get(id); if (info) send(c, { method: "Target.targetCreated", params: { targetInfo: info } }); }
      return;
    case "Target.getTargets":
      return answer(c, m, { targetInfos: [...h.targets].map((id) => targets.get(id)).filter(Boolean) });
    case "Target.getTargetInfo":
      if (m.params?.targetId && !h.targets.has(m.params.targetId)) return refuse(c, m, "aide mux: not this hand's tab");
      return forward(c, m);
    case "Target.createTarget":
      if (h.give && targets.has(h.give)) { const targetId = h.give; h.give = null; return answer(c, m, { targetId }); } // the tab Aide opened for it
      return forward(c, m, { params: { ...m.params, background: true, newWindow: false }, after: (r) => { if (r?.targetId) { h.targets.add(r.targetId); if (h.writer) guarded.add(r.targetId); } } });
    case "Target.attachToTarget":
      if (!h.targets.has(m.params?.targetId)) return refuse(c, m, "aide mux: not this hand's tab");
      // the hand took the tab Aide opened for it by attaching (agent-browser connect does): it is no longer to be handed out.
      // Left set, the Writer's first `tab new` got the form's own tab back and its `tab close` closed the form (a SmartRecruiters form).
      if (h.give === m.params.targetId) h.give = null;
      attaching.set(m.params.targetId, c);
      return forward(c, m, { after: (r) => { if (r?.sessionId) { owner.set(r.sessionId, c); sessTarget.set(r.sessionId, m.params.targetId); c.sessions.add(r.sessionId); if (guarded.has(m.params.targetId)) { inGuarded.add(r.sessionId); guardSession(r.sessionId); } } } });
    case "Target.closeTarget":
      if (!h.targets.has(m.params?.targetId)) return refuse(c, m, "aide mux: not this hand's tab");
      return forward(c, m);
    case "Target.detachFromTarget":
      if (owner.get(m.params?.sessionId) !== c) return refuse(c, m, "aide mux: not this hand's session");
      return forward(c, m);
    case "Target.setAutoAttach": // browser-wide auto attach would hand every tab to every hand
      return answer(c, m, {});
    default:
      return forward(c, m);
  }
}

// ---- Aide's own Chrome: its window (2026-12-07, applying moved there) ---------------------------------------------------
const ANCHOR = "about:blank#aide-anchor";
/** "Open and view" on a tab of Aide's own Chrome: its window comes back if it was minimized or moved off every screen (it keeps
 *  working off-screen: the front tab still draws, measured 2026-12-07). The screen is the one the page reports. Returns what
 *  was done ("" = nothing). */
async function onScreen(targetId, want) {
  const w = await call("Browser.getWindowForTarget", { targetId });
  const b = w.bounds ?? {};
  let did = "";
  if (b.windowState === "minimized" || b.windowState === "fullscreen") { await call("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } }); did = b.windowState; }
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  let s = null;
  try { s = (await call("Runtime.evaluate", { expression: "JSON.stringify({ l: screen.availLeft, t: screen.availTop, w: screen.availWidth, h: screen.availHeight })", returnByValue: true }, sessionId)).result?.value; }
  finally { call("Target.detachFromTarget", { sessionId }).catch(() => {}); }
  // the screen the user works on (given by Aide: macOS's main screen), else the one the page reports
  const sc = want ?? JSON.parse(s ?? "null"), now = (await call("Browser.getWindowBounds", { windowId: w.windowId })).bounds ?? b;
  if (sc && now.windowState === "normal") {
    const seen = Math.min(now.left + now.width, sc.l + sc.w) - Math.max(now.left, sc.l) >= 200 && Math.min(now.top + now.height, sc.t + sc.h) - Math.max(now.top, sc.t) >= 120;
    if (!seen) {
      const width = Math.min(now.width, sc.w), height = Math.min(now.height, sc.h);
      await call("Browser.setWindowBounds", { windowId: w.windowId, bounds: { left: sc.l + Math.round((sc.w - width) / 2), top: sc.t, width, height } });
      did = did ? `${did}, off-screen` : "off-screen";
    }
  }
  if (did) log(`activate: window brought back (${did})`);
  return did;
}

// ---- server -----------------------------------------------------------------------------------------------------------
const body = (req) => new Promise((r) => { let s = ""; req.on("data", (d) => (s += d)); req.on("end", () => r(s)); });
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const out = (code, o) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
  try {
    if (u.pathname === "/mux/status") return out(200, { ok: true, pid: process.pid, up: CDP ? `cdp:${CDP}` : "user", guard: GUARD ? GUARD_V : 0, pointer: Object.fromEntries(shown), hands: Object.fromEntries([...hands].map(([k, h]) => [k, [...h.targets]])), clients: [...clients].map((c) => c.hand) });
    if (u.pathname === "/mux/blocked") { const hand = u.searchParams.get("hand") ?? ""; const l = blocked.get(hand) ?? []; blocked.delete(hand); return out(200, l); } // what the guard stopped since the last ask
    if (u.pathname === "/mux/targets") return out(200, [...targets.values()].filter((t) => t.type === "page").map((t) => { const hand = whoHas(t.targetId) ?? null; return { ...t, hand, ...(hand && hands.get(hand)?.active === t.targetId ? { active: true } : {}) }; }));
    if (req.method !== "POST") return out(404, { error: "not found" });
    if (u.pathname === "/mux/create") { // a background tab, given to the hand as its first tab
      const make = () => call("Target.createTarget", { url: u.searchParams.get("url") || "about:blank", background: true, newWindow: false });
      // Aide's own Chrome starts with no window (dedicated.ts --no-startup-window) and refuses a tab then ("no browser is open",
      // measured 2026-12-07): one blank window is opened behind the user's windows first, and stays as the tabs' home
      const r = await make().catch(async (e) => { if (!/no browser is open/i.test(e.message)) throw e;
        await call("Target.createTarget", { url: ANCHOR, background: true, newWindow: true }); log("no window: opened one in the background"); return make(); });
      const hand = u.searchParams.get("hand");
      if (hand) { const h = handOf(hand); h.targets.add(r.targetId); h.give = r.targetId; h.writer = true; guarded.add(r.targetId); } // an application's tab
      return out(200, { targetId: r.targetId });
    }
    if (u.pathname === "/mux/hand") { const h = handOf(u.searchParams.get("name")); const t = u.searchParams.get("target"); if (t) { h.targets.add(t); h.give = t; } return out(200, { ok: true }); }
    if (u.pathname === "/mux/drop") { hands.delete(u.searchParams.get("hand")); return out(200, { ok: true }); }
    if (u.pathname === "/mux/close") { await call("Target.closeTarget", { targetId: u.searchParams.get("target") }).catch(() => null); return out(200, { ok: true }); } // a tab whose hand never came (closing raises nothing)
    if (u.pathname === "/mux/activate") { // the user's turn ("Open and view"): the guard is disarmed first, so their own press goes through
      const targetId = u.searchParams.get("target");
      if (GUARD) { const s = await call("Target.attachToTarget", { targetId, flatten: true }).catch(() => null);
        if (s?.sessionId) { await call("Runtime.evaluate", { expression: DISARM_EXPR, returnByValue: true }, s.sessionId).catch(() => {}); call("Target.detachFromTarget", { sessionId: s.sessionId }).catch(() => {}); } }
      const scr = (u.searchParams.get("screen") ?? "").split(",").map(Number); // l,t,w,h in screen points, top-left origin
      const want = scr.length === 4 && scr.every(Number.isFinite) && scr[2] > 0 ? { l: scr[0], t: scr[1], w: scr[2], h: scr[3] } : null;
      const moved = CDP ? await onScreen(targetId, want).catch((e) => `?${e.message}`) : ""; // Aide's own Chrome only: never the user's windows
      await call("Target.activateTarget", { targetId }); return out(200, { ok: true, ...(moved ? { window: moved } : {}) });
    }
    if (u.pathname === "/mux/eval") { // Aide's own look at a tab, without a hand: attach, evaluate, detach
      const { sessionId } = await call("Target.attachToTarget", { targetId: u.searchParams.get("target"), flatten: true });
      try { const r = await call("Runtime.evaluate", { expression: await body(req), returnByValue: true, awaitPromise: true }, sessionId); return out(200, { value: r.result?.value ?? null, error: r.exceptionDetails?.text }); }
      finally { call("Target.detachFromTarget", { sessionId }).catch(() => {}); }
    }
    return out(404, { error: "not found" });
  } catch (e) { return out(500, { error: String(e?.message ?? e) }); }
});
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 512 << 20 });
server.on("upgrade", (req, sock, head) => {
  const hand = decodeURIComponent((new URL(req.url, "http://x").pathname.match(/^\/devtools\/browser\/([\w-]+)$/) ?? [])[1] ?? "");
  if (!hand) return sock.destroy();
  wss.handleUpgrade(req, sock, head, (ws) => {
    const c = { ws, hand, discover: false, sessions: new Set(), q: Promise.resolve() };
    clients.add(c);
    log(`hand ${hand} connected`);
    // one queue per hand: a press that waits for the guard's arm keeps its place
    ws.on("message", (raw) => { let m; try { m = JSON.parse(String(raw)); } catch { return; } c.q = c.q.then(() => fromHand(c, m)).catch((e) => log(`hand ${hand}: ${e.message}`)); });
    ws.on("close", () => { // its sessions go with it, or the tab's frames stay paused for a debugger that left
      clients.delete(c);
      for (const s of c.sessions) { owner.delete(s); call("Target.detachFromTarget", { sessionId: s }).catch(() => {}); }
      log(`hand ${hand} left`);
    });
  });
});
server.listen(PORT, "127.0.0.1", () => {
  writeFileSync(STATE, JSON.stringify({ pid: process.pid, port: PORT, up: CDP ? `cdp:${CDP}` : "user", at: new Date().toISOString() }));
  log(`listening on ${PORT}`);
});
