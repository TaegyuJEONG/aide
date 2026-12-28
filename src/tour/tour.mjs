#!/usr/bin/env node
// Aide's explanation tour (설명 투어), 2026-12-07.
//
// The user: explaining by pointing directly at the screen is what sets the product apart, and in the order of understanding: first it shows, then it speaks.
//
// What went wrong before (12-05 "touring the knowledge map hierarchy", the role's own transcript): one model round trip per part, the
// first part took 2 min 25 s (2 min of it a `find /` for a screenshot), the role raised Chrome over the user's app
// (activate), "pointing" was the whole board fitted to the screen, and the words came later as the main's retelling,
// not with the picture. So: the role writes the whole tour ONCE as a script, and this code plays it. No model per step.
//
// The order of one step, and why (only what was checked):
//   1. Where to look comes first. Scroll it into view, Aide's own cursor glides to it, the rest of
//      the page goes dark and only that part stays lit (no pen ring, by design). Signaling (Mayer's multimedia principles): cues that show what is essential help; an
//      on-screen agent pointing at the specific part helped learning and drew the eyes there (Mayer et al. 2020), and an
//      arrow pointed as well as a hand did (so a cursor is enough). Speakers themselves look at a thing just under a
//      second before they name it (Griffin & Bock 2000), so the eye being there first is the natural order.
//   2. Then the words, right away. The voice starts about half a second after the pen (Aide's voice shows a sentence
//      450 ms before it sounds, voice.ts LEAD), never a long gap: temporal contiguity says words and picture together,
//      not one after the other. The sentence is on screen at once, faint, and darkens as the voice reaches it.
//   3. One thing per step, and the user sets the pace: 이전 (previous) · 멈춤 (pause) · 다음 (next), ←/→/space/Esc (segmenting: learner-paced
//      pieces beat one continuous stream). Steps go on by themselves after a short look (dwell), unless paused.
//   4. First step: how many steps and what they are (an outline), so each later step has a place to hang on (Ausubel's
//      advance organizer; pre-training: names and parts before the whole works). Last step: the same parts numbered
//      at once, one sentence of summary.
//   5. A change is shown as before → now next to the thing (step.change), the words say what it does now.
//   6. The user may stop and ask: pressing Aide's talk key pauses the tour (Aide's /events "listening"); when Aide has
//      answered, 이어서 (continue) resumes from the step it stopped at. Going to another tab pauses it too.
//
// The user's screen stays theirs: the real mouse never moves (Aide's cursor is drawn on the page), nothing is focused,
// and the tab is raised only with --front (the user pressed "take the tour"). Clicks in a step's "go" are plain DOM clicks on
// the page's own tab buttons (navigation only: never send, delete or fill).
//
// Run (from the repo root):
//   node src/tour/tour.mjs <script.json> [--front] [--open] [--tab <url prefix>] [--manual] [--mute] [--start N]
//     --open: no tab at the url → open one; a local page (file, localhost) already open is reloaded, so changes show.
//     Aide plays it this way by itself when the user says yes to seeing a role's work (src/show.ts), and reads the
//     "@tour busy|idle|said" lines to know when the floor is free.
//   node src/tour/tour.mjs <script.json> --check            go through every step fast, no voice: which targets are missing
//   node src/tour/tour.mjs <script.json> --probe            only: is the tab there, and is it in front (draws nothing)
// Test only: --cdp <port> plays in another Chrome (headless) instead of the user's; --shots <dir> saves a picture per step.
//
// Script (the role writes it; selectors are checked with --check before playing):
//   { "title": "Memory map tour", "url": "http://127.0.0.1:8800/",
//     "steps": [
//       { "title": "At a glance", "target": "#mm-board", "mark": "spot", "outline": true, "say": "…We'll look at it in four steps…",
//         "go": [{ "click": "#tabs [data-s=aide]" }, …] },              reach the place first, shown as Aide clicking
//       { "title": "Aide memory", "target": ".mm-band.aide", "say": "…" },  mark: focus (default) | spot | none
//         focus: the rest of the page goes dark, only this part stays lit (focus → focus: the light slides over); spot: a light dim
//         a small part (a button, a chip, one line) is also shown bigger in place while lit; "zoom": false never, "zoom": 1.6 that scale
//       "gap" (script or step, ms, default 400): how long after the light lands the voice starts
//       { "title": "…", "target": { "css": ".mm-r", "text": "Designer" }, "click": true, "say": "…" },
//       { "title": "…", "target": "…", "change": { "before": "Prose list", "after": "Three-column map" }, "say": "…" },
//       { "title": "Summary", "target": "#mm-board", "mark": "spot", "number": true, "say": "…" } ],
//     "bye": "That's the end of the tour." }
// Words: one or two short sentences per step, no file names or paths; no * _ ` # (the voice drops them).
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import WebSocket from "ws";

const HERE = dirname(fileURLToPath(import.meta.url));
const AIDE = process.env.AIDE_URL ?? "http://127.0.0.1:8820";
const UI_JSON = process.env.AIDE_UI ?? resolve(HERE, "../../data/ui.json");
// tours play in the Chrome Aide's hands work in (v2/ab.ts applyWhere): its own (2026-12-10), the user's only by their switch
const inUser = () => { try { return process.env.AIDE_APPLY_IN === "user" || (process.env.AIDE_APPLY_IN !== "dedicated" && Number(JSON.parse(readFileSync(resolve(HERE, "../../config/settings.json"), "utf8")).applyInUserChrome ?? 0) === 1); } catch { return false; } };
const USERS = inUser();
const MUX = `http://127.0.0.1:${process.env.AIDE_MUX_PORT ?? (USERS ? 9560 : process.env.AIDE_DEDICATED_MUX_PORT ?? 9561)}`;

// ---------- arguments ----------
const argv = process.argv.slice(2);
const flag = (k) => argv.includes(k);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const file = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && /^--(tab|start|cdp|shots|dwell)$/.test(argv[i - 1])));
if (!file) { console.error("usage: node src/tour/tour.mjs <script.json> [--front] [--tab <url prefix>] [--manual] [--mute] [--check]"); process.exit(2); }
// English mode: the tour never shows or says Korean (src/en-guard.mjs; the code's check already sent such a script back)
const script = (await import("../en-guard.mjs")).tourEnglish(JSON.parse(readFileSync(file, "utf8")));
if (!Array.isArray(script.steps) || !script.steps.length) { console.error("script: steps must be a non-empty list"); process.exit(2); }
const CHECK = flag("--check"), MUTE = flag("--mute") || CHECK, AUTO = !flag("--manual"), FRONT = flag("--front"), OPEN = flag("--open");
const CDP_PORT = opt("--cdp"), SHOTS = opt("--shots"), DWELL = Number(opt("--dwell") ?? 700);
const asHref = (u) => { try { return new URL(u).href; } catch { return u; } };   // as Chrome writes it (Korean paths encoded)
const TAB = asHref(opt("--tab") ?? script.url ?? "");
// told on stdout (src/show.ts TourPlayer) and to Aide itself, whoever started this tour: while it shows and says, Aide's
// inbox does not ask or read anything (the quiet between two steps is part of the explanation)
let beat = null;
const tell = (state) => { if (!MUTE) void post("/api/tour", { id: `tour${process.pid}`, state }); };
const mark = (s) => {
  console.log(`@tour ${s}`);
  if (s === "busy") { tell("busy"); beat ??= setInterval(() => tell("busy"), 2000); }
  else { clearInterval(beat); beat = null; tell("idle"); }
};
const t00 = Date.now();
const log = (s) => console.log(`[tour ${((Date.now() - t00) / 1000).toFixed(1)}s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// ---------- one CDP connection to the tab ----------
class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.wait = new Map(); this.on = () => {};
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.id !== undefined) { const w = this.wait.get(m.id); if (!w) return; this.wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); }
      else this.on(m);
    });
  }
  static open(url) {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 << 20 });
      const t = setTimeout(() => { ws.terminate(); rej(new Error("connect timeout")); }, 4000);
      ws.once("open", () => { clearTimeout(t); res(new Cdp(ws)); });
      ws.once("error", (e) => { clearTimeout(t); rej(e); });
    });
  }
  call(method, params = {}, sessionId, ms = 15000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.wait.delete(id); rej(new Error(`${method} timeout`)); }, ms);
      this.wait.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}
const getJson = (url, method = "GET") => fetch(url, { method, signal: AbortSignal.timeout(4000) }).then((r) => r.json());

async function connect() {
  const match = (t) => t.type === "page" && (!TAB || String(t.url).startsWith(TAB) || t.targetId === TAB || t.id === TAB);
  if (CDP_PORT) {   // a test Chrome of its own
    const list = await getJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const t = list.find(match);
    if (!t && !(OPEN && TAB)) throw new Error(`no tab at ${TAB} in the Chrome on ${CDP_PORT}`);
    const ver = await getJson(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const cdp = await Cdp.open(ver.webSocketDebuggerUrl);
    if (t) return { cdp, targetId: t.id };
    return { cdp, targetId: (await cdp.call("Target.createTarget", { url: TAB })).targetId, opened: true };
  }
  // through Aide's one connection (cdpmux): this tour is a hand of its own, pinned to one tab
  const list = await getJson(`${MUX}/mux/targets`).catch(() => null);
  if (!list) throw new Error("Aide's Chrome connection (cdpmux) is off");
  const t = list.find(match);
  if (!t && !(OPEN && TAB)) throw new Error(`no tab at ${TAB} in Aide's Chrome`);
  const hand = `tour${process.pid}`;
  let targetId = t?.targetId;
  if (t) await getJson(`${MUX}/mux/hand?name=${hand}&target=${targetId}`, "POST");
  else targetId = (await getJson(`${MUX}/mux/create?hand=${hand}&url=${encodeURIComponent(TAB)}`, "POST")).targetId;
  if (!targetId) throw new Error(`could not open ${TAB}`);
  return { cdp: await Cdp.open(`ws://127.0.0.1:${MUX.split(":").pop()}/devtools/browser/${hand}`), targetId, hand, opened: !t };
}

// ---------- Aide's voice, and when it really sounds ----------
const forVoice = (t) => String(t ?? "").replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim();   // what voice.ts speaks
const readUi = () => { try { return JSON.parse(readFileSync(UI_JSON, "utf8")); } catch { return null; } };
function post(path, body) {
  return new Promise((res) => {
    const u = new URL(AIDE + path), data = JSON.stringify(body ?? {});
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }, timeout: 2500 }, (r) => { r.resume(); res(r.statusCode); });
    req.on("error", () => res(0)); req.on("timeout", () => { req.destroy(); res(0); });
    req.end(data);
  });
}
const quiet = () => post("/api/quiet");   // stop Aide's voice (the same as starting to write in Aide's box)

// ---------- the tour ----------
const { cdp, targetId, hand, opened } = await connect();
let session = (await cdp.call("Target.attachToTarget", { targetId, flatten: true })).sessionId;
const call = (m, p) => cdp.call(m, p, session);
const evalp = async (expr, awaitPromise = false) => {
  const r = await call("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
};
const PLAYER = readFileSync(resolve(HERE, "player.js"), "utf8");
if (flag("--probe")) {   // is the tab there and in front? Draws nothing.
  const v = await evalp("JSON.stringify({ title: document.title, url: location.href, visible: document.visibilityState === 'visible' })");
  console.log(v);
  await cdp.call("Target.detachFromTarget", { sessionId: session }).catch(() => {});
  if (hand) await getJson(`${MUX}/mux/drop?hand=${hand}`, "POST").catch(() => {});
  cdp.close(); process.exit(0);
}
if (OPEN) {   // the page as it is now: a new tab finishes loading; a local page already open is loaded again
  const local = /^(file:|https?:\/\/(127\.0\.0\.1|localhost)[:\/])/.test(TAB);
  if (!opened && local && !CHECK) { await call("Page.reload", {}); await sleep(250); }
  for (let i = 0; i < 60; i++) {
    if (await evalp("document.readyState === 'complete' && location.href !== 'about:blank'").catch(() => false)) break;
    await sleep(250);
  }
  await sleep(300);   // pages that draw themselves after load
}
// Page.enable is not used: through cdpmux it would also make links in the user's tab open in the same tab (NO_NEW_TAB)
let ready = false;
await call("Runtime.enable");
await call("Runtime.addBinding", { name: "__aideTourCmd" });
const EN = /^en/i.test(String(process.env.VS_LOCALE ?? (() => { try { return JSON.parse(readFileSync(resolve(HERE, "../../config/settings.json"), "utf8")).locale; } catch { return ""; } })()));   // same locale as src/lang.mjs
async function inject() { await evalp(`window.__aideTourEn = ${EN}`); await evalp(PLAYER); return evalp(`__aideTour.load(${JSON.stringify(script)})`); }

const last = script.steps.length - 1;
let cur = Math.max(0, Math.min(last, Number(opt("--start") ?? 0)));
let gen = 0;                 // each play() has its number: a press of previous/next/pause makes older ones stop where they are
let state = "idle";
let speaking = false;
const report = [];
let done = null; const finished = new Promise((r) => (done = r));

async function shot(name) {
  if (!SHOTS) return;
  try { const r = await call("Page.captureScreenshot", { format: "png" }); writeFileSync(resolve(SHOTS, `${name}.png`), Buffer.from(r.data, "base64")); } catch (e) { log(`shot failed: ${e.message}`); }
}
const setState = (s) => { state = s; return evalp(`__aideTour && __aideTour.state(${JSON.stringify(s)})`).catch(() => {}); };

// Say one step's words in Aide's voice and keep the page's words in step with the sound (ui.json: sayAt = when the
// sentence really starts, sayMs = how long it sounds, said/sayTo = which chars of Aide's caption that sentence is).
async function speak(text, my) {
  const clean = forVoice(text);
  if (!clean) return;
  const simulate = async (why) => {
    const sp = Number(readUi()?.speed) || 1.4, ms = Math.round(clean.length * 140 / sp), at = Date.now() + 450;
    await evalp(`__aideTour.voice(${JSON.stringify({ from: 0, to: clean.length, at, ms })})`).catch(() => {});
    if (why) log(`voice: ${why}, timing only (${ms} ms)`);
    const end = at + ms;
    while (Date.now() < end && my === gen) await sleep(60);
  };
  if (MUTE) return simulate("");
  const t0 = Date.now();
  speaking = true;
  const code = await post("/api/say", { text: clean });
  if (code !== 202) { speaking = false; return simulate(`Aide did not take it (${code || "off"})`); }
  const key = clean.slice(0, 14);
  let seen = "", first = 0, lastEnd = 0;
  const limit = t0 + 8000 + clean.length * 260;
  while (my === gen && Date.now() < limit) {
    const d = readUi();
    const reply = String(d?.reply ?? ""), idx = reply.lastIndexOf(key);
    if (idx >= 0 && Number(d.sayAt) >= t0 - 20 && Number(d.sayTo) > idx) {
      const from = Math.max(0, d.said - idx), to = Math.min(clean.length, d.sayTo - idx), at = Number(d.sayAt), ms = Number(d.sayMs) || 0;
      const k = `${from},${to},${at}`;
      if (k !== seen) {
        seen = k;
        if (!first) first = at;
        await evalp(`__aideTour.voice(${JSON.stringify({ from, to, at, ms })})`).catch(() => {});
      }
      lastEnd = at + (ms || 2500);
      if (to >= clean.length - 2 && Date.now() >= lastEnd) break;   // the last sentence has sounded
    } else if (first && d?.mode !== "speaking" && Date.now() > lastEnd) break;
    await sleep(40);
  }
  speaking = false;
  return first || null;
}

// Aide's voice takes a while from asking to sound (measured 12-07: 1.29 s, of which 450 ms is voice.ts LEAD). The page
// says when its cursor starts the last glide and how long the glide takes ("aim"); the voice is asked for then, so that
// it sounds about 0.4 s after the pen lands: eye first, ear right after, no dead second in between.
let lagMs = 1100;            // the shortest ask→sound seen so far (shortest, so the voice never comes before the pen)
let onAim = null;
async function play(i) {
  const my = ++gen;
  cur = i;
  const st = script.steps[i];
  mark("busy");
  await setState("playing");
  const t = Date.now();
  let aimed; const aim = new Promise((r) => (aimed = r)); onAim = aimed;
  const showing = evalp(`__aideTour.show(${i})`, true).catch((e) => ({ ok: false, why: e.message }));
  const first = await Promise.race([aim.then((ms) => ({ aim: ms })), showing.then(() => ({}))]);
  let talking = null, askedAt = 0;
  const gap = Number(st.gap ?? script.gap ?? 400);   // ms from the pen (or the light) landing to the first sound
  if (first.aim != null && !CHECK) talking = sleep(Math.max(0, first.aim + gap - lagMs)).then(() => { if (my !== gen) return null; askedAt = Date.now(); return speak(st.say, my); });
  const r = await showing;
  onAim = null;
  if (my !== gen) return;
  const picMs = Date.now() - t;
  if (!r?.ok) log(`step ${i + 1} "${st.title ?? ""}": NOT FOUND ${r?.why ?? ""}`);
  if (!talking && !CHECK) { askedAt = Date.now(); talking = speak(st.say, my); }
  void shot(`${String(i + 1).padStart(2, "0")}-a-pen`);
  const sounded = talking ? await talking : null;   // epoch ms the voice started, or null
  if (sounded && askedAt) lagMs = Math.min(lagMs, sounded - askedAt);
  const afterPen = sounded && r?.at ? sounded - r.at : undefined;
  if (afterPen != null) log(`step ${i + 1}: voice sounded ${afterPen} ms after the pen`);
  report.push({ step: i + 1, title: st.title ?? "", found: !!r?.ok, why: r?.ok ? undefined : r?.why, pictureMs: picMs, soundAfterPenMs: afterPen });
  if (my !== gen) return;
  if (!CHECK) await shot(`${String(i + 1).padStart(2, "0")}-b-said`);
  if (i >= last) {
    mark("said");
    if (CHECK || flag("--once")) return finish();
    return setState("waiting");
  }
  if (CHECK) return play(i + 1);
  if (!AUTO) return setState("waiting");
  await setState("waiting");
  const wait = Number(st.dwell ?? DWELL);
  const until = Date.now() + wait;
  while (Date.now() < until && my === gen) await sleep(50);
  if (my === gen) play(i + 1);
}

async function finish() {
  gen++;
  mark("idle");
  if (speaking) await quiet();
  await evalp(`__aideTour && __aideTour.end()`).catch(() => {});
  log(`ended at step ${cur + 1}/${last + 1}`);
  console.log(JSON.stringify({ tour: script.title, steps: report }, null, 1));
  done();
}

async function command(c) {
  if (c.cmd !== "aim") log(`user: ${c.cmd}${c.why ? ` (${c.why})` : ""}`);
  if (c.cmd === "aim") { onAim?.(Number(c.ms) || 0); return; }
  if (c.cmd === "end") return finish();
  if (c.cmd === "pause") { mark("idle"); gen++; if (speaking) await quiet(); return setState("paused"); }
  if (c.cmd === "resume") return play(cur);                 // this step again from its start: the words were cut
  if (c.cmd === "next") { if (speaking) await quiet(); return cur >= last ? finish() : play(cur + 1); }
  if (c.cmd === "prev") { if (speaking) await quiet(); return play(Math.max(0, cur - 1)); }
  if (c.cmd === "goto" && Number.isInteger(c.i)) { if (speaking) await quiet(); return play(Math.max(0, Math.min(last, c.i))); }
}

cdp.on = (m) => {
  if (m.sessionId && m.sessionId !== session) return;
  if (m.method === "Runtime.bindingCalled" && m.params?.name === "__aideTourCmd") {
    let c; try { c = JSON.parse(m.params.payload); } catch { return; }
    void command(c);
  }
  // the page was reloaded (a new main-frame context): draw again and replay the step it was on
  const ctx = m.params?.context;
  if (m.method === "Runtime.executionContextCreated" && ready && ctx?.auxData?.isDefault && ctx.auxData.frameId === targetId) {
    void (async () => { await sleep(600); try { await inject(); log("page reloaded: tour drawn again"); void play(cur); } catch (e) { log(`re-inject failed: ${e.message}`); } })();
  }
  // only the tour's own session: through cdpmux Aide's own sessions on this tab (raising it, a look) are told here too, and
  // taking their detach for a gone tab ended the tour with its bar still drawn, every button dead (2026-12-10)
  if ((m.method === "Target.detachedFromTarget" && m.params?.sessionId === session) || (m.method === "Inspector.detached" && m.sessionId === session)) { log("tab gone"); mark("idle"); done(); }
};

// The user pressing Aide's talk key is a question: the tour waits, and offers "continue" once Aide has answered.
function listenToAide() {
  if (MUTE) return;
  const req = http.get(`${AIDE}/events`, (res) => {
    let buf = "", asked = false;
    res.on("data", (chunk) => {
      buf += chunk;
      let k;
      while ((k = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, k); buf = buf.slice(k + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
        if (!ev || ev === "snapshot") continue;
        let d; try { d = JSON.parse(data ?? "null"); } catch { continue; }
        if (ev === "mode" && d === "listening" && (state === "playing" || state === "waiting")) { asked = true; gen++; speaking = false; mark("idle"); log("user started talking to Aide: tour waits"); void setState("asking"); }
        if (asked && ((ev === "event" && /^(done|stopped|error)$/.test(d?.type)) || (ev === "mode" && d === "idle"))) { asked = false; if (state === "asking") void setState("answered"); }
      }
    });
  });
  req.on("error", () => {});
}

// ---------- go ----------
const first = await inject();
ready = true;
log(`tour "${script.title ?? ""}": ${first.steps} steps on ${TAB || targetId}${CDP_PORT ? ` (test Chrome :${CDP_PORT})` : ""}`);
if (FRONT) {
  if (CDP_PORT) await cdp.call("Target.activateTarget", { targetId }).catch(() => {});
  else await getJson(`${MUX}/mux/activate?target=${targetId}`, "POST").catch(() => {});
  // Aide's own Chrome can run next to the user's: the one with its debugging port comes in front
  if (!CDP_PORT && !USERS) spawnSync("sh", ["-c", `p=$(ps -axo pid=,command= | grep -- "--remote-debugging-port=${Number(process.env.AIDE_DEDICATED_CDP ?? process.env.VS_CDP_PORT ?? 9444)}" | grep -v -- "--type=" | grep -v grep | awk '{print $1}' | head -1); [ -n "$p" ] && osascript -l JavaScript -e "ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier($p).activateWithOptions(2)"`]);
}
// nobody talks to a tab nobody sees: start when it is in front
for (let said = false; ; ) {
  const w = await evalp("__aideTour.where()").catch(() => null);
  if (w?.visible) break;
  if (!said) { log("waiting for the tab to be in front (or run with --front)"); said = true; }
  await sleep(400);
}
// stopped from outside (the user said stop, or another tour starts): the drawing goes, Aide's voice is left alone
process.once("SIGTERM", () => { speaking = false; void finish(); setTimeout(() => process.exit(0), 1500); });
listenToAide();
void play(cur);
await finished;
mark("idle");
await sleep(50);
if (hand) await getJson(`${MUX}/mux/drop?hand=${hand}`, "POST").catch(() => {});
cdp.close();
process.exit(0);
