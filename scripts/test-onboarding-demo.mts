// One-command proof for the first-run example (steps 6-12): the demo form, the example board cards, the tour.
//   npx tsx scripts/test-onboarding-demo.mts
// Everything runs in a temporary home on port 8963 (never the real ~/.aide). It needs Python 3, Node and Google Chrome (headless).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { checkTour } from "../src/tour/check.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CC = join(ROOT, "command-center");
const PORT = Number(process.env.DEMO_TEST_PORT ?? 8963);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.AIDE_CHECK_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const HOME = mkdtempSync(join(tmpdir(), "aide-demo-test-"));
const AIDE_HOME = join(HOME, "aide");
mkdirSync(AIDE_HOME, { recursive: true });

let fails = 0;
const ok = (cond: unknown, name: string, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && extra ? `  (${extra})` : ""}`); if (!cond) fails++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const kids: ChildProcess[] = [];
const cleanup = () => { for (const k of kids) try { k.kill("SIGKILL"); } catch {} setTimeout(() => rmSync(HOME, { recursive: true, force: true }), 300); };

const get = (p: string) => fetch(BASE + p, { cache: "no-store" });
const post = (p: string, body: unknown) => fetch(BASE + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const board = async () => (await (await get("/api/work-board")).json()).cards as any[];

async function main() {
  // ---- a Command Center of its own, with the example project seeded in a temporary home
  const env = { ...process.env, HOME, AIDE_HOME, CC_DIR: CC, AIDE_RUNNING_FILE: "" };
  const seed = spawnSync("python3", ["-m", "cc.fundraising", "seed", "--home", AIDE_HOME], { cwd: CC, env, encoding: "utf8" });
  ok(seed.status === 0, "the example project seeds into a temp home", seed.stderr);
  const srv = spawn("python3", ["-m", "cc.server", "--port", String(PORT)], { cwd: CC, env, stdio: "ignore" });
  kids.push(srv);
  for (let i = 0; i < 50; i++) { try { if ((await get("/api/fundraising/state")).ok) break; } catch {} await sleep(200); }

  // ---- 1. the pages
  for (const step of ["apply", "fill", "coach", "dash", "tour"]) {
    const r = await get(`/demo/apply?step=${step}`), t = await r.text();
    ok(r.status === 200 && /Founder Program \(example\)/.test(t) && /Example/.test(t), `GET /demo/apply?step=${step} is the example form`);
    ok(!HANGUL.test(t) && !/Y Combinator/i.test(t), `step=${step} page has no Korean and never says Y Combinator`);
  }
  ok((await get("/demo/nothing")).status === 404, "other /demo files are not served");
  const sigJs = await get("/demo/signals.js");
  ok(sigJs.status === 200, "GET /demo/signals.js");

  // ---- 2. the signal logic: Fix, Ignore and Fix all only cut or reword; the Coach uses only profile facts
  await import(join(CC, "cc/demo/signals.js"));
  const S = (globalThis as any).DemoSignals;
  const state = await (await get("/api/fundraising/state")).json();
  const F = S.facts(state);
  ok(F.live > 5, "the form reads the profile from /api/fundraising/state", `live rows ${F.live}`);
  const coach = S.coachAnswer(F).text;
  ok(S.newFacts(F.text, coach).length === 0, "the Coach's version has no word or number that is not in the profile", S.newFacts(F.text, coach).join(","));
  ok(/\b5 hours\b/.test(F.text) && /\b22 of the 30\b/.test(F.text), "the profile shows the facts the Coach uses (5 hours, 22 of 30)");
  for (const key of ["make", "idea"]) {
    const segs = key === "make" ? S.makeAnswer(F) : S.ideaAnswer();
    const before = S.textOf(segs, {}), after = S.textOf(segs, S.fixAll(segs, {}));
    ok(after !== before && after.length < before.length, `Fix all changes the ${key} answer and makes it shorter`);
    ok(S.newFacts(before, after).length === 0, `Fix all on the ${key} answer adds no new fact`, S.newFacts(before, after).join(","));
    ok(!/[\u2014]/.test(after) && !/seamlessly|passionate|fragmented/i.test(after), `Fix all removes the signals from the ${key} answer`);
  }

  // ---- 3. the example board cards on the real board
  ok((await board()).filter((c) => /^demo-/.test(c.id)).length === 0, "the board starts without example cards");
  await post("/api/demo/board", { phase: "run" });
  let cards = (await board()).filter((c) => /^demo-/.test(c.id));
  ok(cards.length === 2 && cards.every((c) => c.lane === "running"), "run: two example cards are In progress", JSON.stringify(cards.map((c) => c.lane)));
  ok(cards.some((c) => c.role === "Coder" && /Find the AI signals/.test(c.goal)) && cards.some((c) => c.role === "Designer" && /Design how they are marked/.test(c.goal)), "run: Coder 'Find the AI signals' and Designer 'Design how they are marked'");
  ok(cards.every((c) => /example/i.test(c.goal)), "run: both cards say Example");
  ok(cards.every((c) => !HANGUL.test(`${c.goal} ${c.chip} ${c.summary}`)), "run: no Korean on the cards", cards.map((c) => c.chip).join("|"));
  await post("/api/demo/board", { phase: "review" });
  cards = (await board()).filter((c) => /^demo-/.test(c.id));
  ok(cards.length === 2 && cards.every((c) => c.lane === "mine" && c.need === "check"), "review: both example cards are in Needs review", JSON.stringify(cards.map((c) => [c.lane, c.need])));
  ok(cards.every((c) => !HANGUL.test(`${c.goal} ${c.chip} ${c.summary}`)), "review: no Korean on the cards");
  const bp = await (await get("/api/work-board")).json();
  ok(bp.projects.some((p: any) => p.id === "demo-command-center" && p.name === "Command Center"), "the board tab is named Command Center");
  await post("/api/demo/board", { phase: "clear" });
  ok((await board()).filter((c) => /^demo-/.test(c.id)).length === 0, "clear: the example cards are gone");
  ok(!(await (await get("/api/work-board")).json()).projects.some((p: any) => p.id === "demo-command-center"), "clear: the example project is gone");
  await post("/api/demo/board", { phase: "run" }); await post("/api/demo/board", { phase: "clear" });
  ok((await board()).filter((c) => /^demo-/.test(c.id)).length === 0, "run then clear again works (second run)");
  const bad = await fetch(BASE + "/api/demo/board", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phase: "x" }) });
  ok(bad.status === 400, "an unknown phase is refused");

  // ---- 4. the pages in a real (headless) Chrome, and Fix / Ignore / Fix all while the tour runs
  const dir = mkdtempSync(join(tmpdir(), "aide-demo-chrome-"));
  // a test Chrome of its own: its own port (not the user's) and its own temporary profile folder
  const port = String(process.env.DEMO_TEST_CDP ?? 9763);
  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
  kids.push(chrome);
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { await sleep(150); try { up = (await fetch(`http://127.0.0.1:${port}/json/version`)).ok; } catch {} }
  ok(up, "a headless Chrome starts");
  if (!up) return;
  const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(ver.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.once("open", r));
  let id = 0; const waits = new Map<number, (v: any) => void>();
  ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.id && waits.has(m.id)) { waits.get(m.id)!(m); waits.delete(m.id); } });
  const send = (method: string, params: any = {}, sessionId?: string) => new Promise<any>((res) => { const i = ++id; waits.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const { result: { targetId } } = await send("Target.createTarget", { url: "about:blank" });
  const { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (m: string, p: any = {}) => send(m, p, sessionId);
  await send("Target.setDiscoverTargets", { discover: true });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const ev = async (expr: string) => { const r = (await cdp("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result?.value; };
  const open = async (step: string, more = "&tour=0") => { await cdp("Page.navigate", { url: `${BASE}/demo/apply?step=${step}&pill=0${more}` }); await sleep(300); for (let i = 0; i < 80; i++) { if (await ev("!!(window.__demo && window.__demo.done)").catch(() => false)) break; await sleep(250); } await sleep(900); };
  // a real mouse click (trusted), so it also shows that the tour's dark layer does not eat clicks
  const click = async (sel: string) => {
    const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const b=e.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+Math.min(b.height/2,12)}})()`);
    if (!r) throw new Error(`click: no ${sel}`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
    await sleep(250);
  };

  // apply: the whole form on one screen
  await open("apply");
  let m = await ev(`(()=>{const a=document.querySelector('#hd').getBoundingClientRect(),b=document.querySelector('.sub').getBoundingClientRect();return {top:a.top,bottom:b.bottom,h:innerHeight}})()`);
  ok(m.top >= 0 && m.bottom <= m.h, "apply: the whole form fits on screen", JSON.stringify(m));
  ok(await ev("[...document.querySelectorAll('.in')].filter(e=>e.textContent.trim()).length === 1"), "apply: only the user's own Idea answer is filled before the fill");
  // fill: ten steps, badges readable at the end, form still on screen
  await open("fill");
  const evs = await ev("window.__demo.events.filter(e=>e.type==='fill-progress').map(e=>e.n+'/'+e.total)");
  ok(evs.length === 10 && evs[0] === "1/10" && evs[9] === "10/10", "fill: reports Filling 1 of 10 ... 10 of 10", evs.join(","));
  m = await ev(`(()=>{const t=document.querySelector('.tg.show'),s=window.__demo.scale,a=document.querySelector('#hd').getBoundingClientRect(),b=document.querySelector('.sub').getBoundingClientRect();return {px:parseFloat(getComputedStyle(t).fontSize)*s,top:a.top,bottom:b.bottom,h:innerHeight}})()`);
  ok(m.px >= 11, "fill: badges stay readable after the fill (at least 11 px on screen)", String(m.px));
  ok(m.top >= 0 && m.bottom <= m.h, "fill: the filled form fits on screen");
  const tags = await ev("[...document.querySelectorAll('.tg.show')].map(e=>e.textContent)");
  ok(tags.filter((t: string) => t === "From your profile").length === 8 && tags.includes("Yours") && tags.some((t: string) => /Only you/.test(t)), "fill: 8 from your profile, 1 Yours, 1 only you", tags.join("|"));
  // coach: Use it is kept for the later steps
  await open("coach");
  ok((await ev("document.querySelector('#coachText').textContent")) === coach, "coach: the box shows the profile-only version");
  await click("#useIt");
  ok((await ev("localStorage.getItem('aide-demo-coach')")) === "use", "coach: Use it is kept");
  await open("tour");
  ok((await ev("document.querySelector('#q8 .in').textContent")) === coach && (await ev("document.querySelector('#q8 .tg').textContent")) === "Coach's version", "the kept choice shows in the tour step (called the Coach's version)");
  ok(await ev("document.querySelectorAll('#q8 .sig').length === 0 && !!document.querySelector('#q8 .ebar .bt.new.zero')"), "the Coach's answer has no signals to mark (count 0)");
  await open("dash");
  ok(await ev("!!document.querySelector('#dash.ring') && !document.querySelector('.ebar')"), "dash: the long dash is ringed and no dead Shorter / Rewrite / Sources buttons are drawn");
  await open("coach");   // a new run starts again with the Coach undecided
  ok((await ev("localStorage.getItem('aide-demo-coach')")) === null, "coach: a new run starts undecided");

  // the tour, playing over the form (the real player, muted, manual)
  await send("Target.closeTarget", { targetId });
  const script = JSON.parse(readFileSync(join(ROOT, "src/tour/onboarding-fix.json"), "utf8"));
  script.url = `${BASE}/demo/apply?step=tour&tour=0`;
  const sfile = join(HOME, "tour.json"); writeFileSync(sfile, JSON.stringify(script));
  const tour = spawn(process.execPath, [join(ROOT, "src/tour/tour.mjs"), sfile, "--cdp", port, "--open", "--mute", "--manual", "--front", "--start", "2"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  kids.push(tour);
  let tourOut = ""; tour.stdout.on("data", (d) => { tourOut += d; }); tour.stderr.on("data", (d) => { tourOut += d; });
  let page = "";
  for (let i = 0; i < 60 && !page; i++) { await sleep(250); const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); page = l.find((t: any) => t.type === "page" && String(t.url).includes("/demo/apply"))?.id ?? ""; }
  ok(!!page, "the tour opens the example form");
  const { result: { sessionId: s2 } } = await send("Target.attachToTarget", { targetId: page, flatten: true });
  const cdp2 = (m: string, p: any = {}) => send(m, p, s2);
  const ev2 = async (expr: string) => (await cdp2("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const click2 = async (sel: string) => {
    const r = await ev2(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const b=e.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+Math.min(b.height/2,12)}})()`);
    if (!r) throw new Error(`click: no ${sel}`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp2("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
    await sleep(250);
  };
  for (let i = 0; i < 60; i++) { if ((await ev2("window.__aideTour && __aideTour.where().state") ) === "waiting") break; await sleep(250); }
  ok((await ev2("!!document.getElementById('aide-tour-host')")) === true && (await ev2("__aideTour.where().state")) === "waiting", "the tour is on (step 3 of 5: Press Fix or Ignore) with its Next and one counter");
  ok((await ev2("document.querySelector('#aide-tour-host').shadowRoot.querySelector('.n').textContent")) === "3/5", "one counter (3/5)");
  ok((await ev2("document.querySelector('#aide-tour-host').shadowRoot.querySelectorAll('button[data-c=next]').length")) === 1, "one Next button");
  ok((await ev2("!!document.querySelector('#q4 .pop.show')")) === true, "step 3: the tour opened the long-dash pop-up");
  const rectOf = () => ev2("JSON.stringify(document.querySelector('#q4 .in').getBoundingClientRect())");
  const r0 = await rectOf();
  const sigs = (k: string) => ev2(`JSON.stringify(window.__demo.signals('${k}'))`).then((x: string) => JSON.parse(x));
  const orig = (await sigs("make")).text;
  ok((await sigs("make")).left === 3, "three AI signals in the answer");
  ok((await ev2("document.querySelectorAll('#q8 .sig').length")) === 2, "the Idea answer is flagged too (2 signals)");
  ok((await rectOf()) === r0, "opening the pop-up does not move the text box");
  await click2("#q4 .pop [data-fix]");   // a real mouse click through the tour's layer
  let a = await sigs("make");
  ok(a.left === 2 && /studios: classes/.test(a.text) && !/\u2014/.test(a.text), "Fix works during the tour: the long dash becomes a colon", a.text);
  ok((await rectOf()) === r0, "Fix does not move the text box");
  ok((await ev2("!!document.getElementById('aide-tour-host')")) === true, "the tour is still on after Fix");
  await click2("#sig1");   // the next signal: open its pop-up, then Ignore
  ok((await ev2("!!document.querySelector('#q4 .pop.show')")) === true, "pressing an underlined signal opens its pop-up");
  await click2("#q4 .pop [data-ign]");
  a = await sigs("make");
  ok(a.left === 1 && /seamlessly streamlines/.test(a.text), "Ignore works during the tour: the sentence stays, one signal is left", a.text);
  await click2("#q4 .bt.fix");
  a = await sigs("make");
  ok(a.left === 0 && /^Kilnbook makes booking for pottery studios: classes/.test(a.text) && !/In short/.test(a.text), "Fix all works during the tour", a.text);
  const fixedIgnoredFree = S.newFacts(orig, a.text);
  ok(fixedIgnoredFree.length === 0, "Fix all adds no new fact", fixedIgnoredFree.join(","));
  await click2("#q8 .bt.fix");
  const idea = await sigs("idea");
  ok(idea.left === 0 && idea.text === "We want to help small creative businesses grow.", "Fix all on the Idea answer only cuts and rewords", idea.text);
  ok(!HANGUL.test(await ev2("document.body.innerText")) && !HANGUL.test(tourOut), "no Korean on the page or in the tour output");
  tour.kill("SIGTERM");


  // ---- 4b. the in-page tour (step 12 inside the welcome page): stops, one Next, one counter, messages to the parent
  const said = script.steps.map((x: any) => x.say);
  const t3 = (await send("Target.createTarget", { url: "about:blank" })).result.targetId;
  const s3 = (await send("Target.attachToTarget", { targetId: t3, flatten: true })).result.sessionId;
  const c3 = (m: string, p: any = {}) => send(m, p, s3);
  const e3 = async (expr: string) => (await c3("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const k3 = async (sel: string) => {
    const r = await e3(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const b=e.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+Math.min(b.height/2,12)}})()`);
    if (!r) throw new Error(`click: no ${sel}`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await c3("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
    await sleep(250);
  };
  await c3("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await c3("Page.navigate", { url: `${BASE}/demo/apply?step=tour&pill=0` });
  for (let i = 0; i < 60; i++) { await sleep(250); if (await e3("window.__demo && __demo.events.some(e=>e.type==='tour-stop')")) break; }
  const stops = () => e3("JSON.stringify(__demo.events.filter(e=>e.type==='tour-stop').map(e=>[e.n,e.total,e.say]))").then((x: string) => JSON.parse(x));
  ok(JSON.stringify(await stops()) === JSON.stringify([[1, 5, said[0]]]), "in-page tour: stop 1 of 5 is reported with its line", JSON.stringify(await stops()));
  ok((await e3("document.querySelector('#tn').textContent")) === "1/5" && (await e3("document.querySelectorAll('#tbar button').length")) === 1, "in-page tour: one Next and one counter");
  const curAt = () => e3("document.querySelector('#tcur').style.transform");
  const c1 = await curAt();
  await k3("#q4 .in");   // the user clicks somewhere else: Aide's cursor does not follow
  await sleep(300);
  ok((await curAt()) === c1, "in-page tour: the cursor does not follow the user's clicks");
  await k3("#tnext"); await sleep(500);
  ok((await curAt()) !== c1 && (await stops()).length === 2, "in-page tour: the cursor moves when the stop changes");
  await k3("#tnext"); await sleep(500);   // stop 3: Press Fix or Ignore
  ok((await e3("!!document.querySelector('#q4 .pop.show')")) === true, "in-page tour: stop 3 opens the pop-up");
  const rr = await e3("JSON.stringify(document.querySelector('#q4 .in').getBoundingClientRect())");
  await k3("#q4 .pop [data-fix]");
  ok((await e3("__demo.signals('make').left")) === 2 && (await e3("JSON.stringify(document.querySelector('#q4 .in').getBoundingClientRect())")) === rr, "in-page tour: Fix works during the tour and the text box stays put");
  await c3("Runtime.evaluate", { expression: "window.postMessage({type:'tour-next'},'*')" }); await sleep(500);   // the runner's Next, from outside
  await k3("#q4 .bt.fix");
  ok((await e3("__demo.signals('make').left")) === 0, "in-page tour: Fix all works at stop 4");
  await k3("#tnext"); await sleep(500);
  ok(JSON.stringify((await stops()).map((x: any) => x[2])) === JSON.stringify(said), "in-page tour: the five lines are the same as in the tour script", JSON.stringify(await stops()));
  await k3("#tnext"); await sleep(400);
  ok(await e3("__demo.events.some(e=>e.type==='tour-done') && __demo.tourDone === true"), "in-page tour: tour-done is reported after the last stop");
  await c3("Page.navigate", { url: `${BASE}/demo/apply?step=tour&pill=0&auto=0` });
  for (let i = 0; i < 40; i++) { await sleep(250); if (await e3("window.__demo && __demo.events.some(e=>e.type==='tour-stop')")) break; }
  ok((await e3("getComputedStyle(document.querySelector('#tbar')).display")) === "none", "auto=0: the page draws no Next of its own");
  await c3("Runtime.evaluate", { expression: "window.postMessage({type:'tour-next'},'*')" }); await sleep(400);
  ok((await e3("__demo.events.filter(e=>e.type==='tour-stop').length")) === 2, "auto=0: a tour-next message moves to the next stop");
  await send("Target.closeTarget", { targetId: t3 });
  // ---- 5. the tour script passes the tour checker (the code's own check, in a hidden Chrome)
  const chk = await checkTour([sfile], { timeoutMs: 60_000 });
  ok(chk.ok, "the tour script passes the tour checker (--check in a hidden Chrome)", chk.why ?? chk.failed.join(" / "));
  ok(!HANGUL.test(readFileSync(join(ROOT, "src/tour/onboarding-fix.json"), "utf8")), "the tour script has no Korean");
}

main().catch((e) => { console.error(e); fails++; }).finally(() => { console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED"); cleanup(); setTimeout(() => process.exit(fails ? 1 : 0), 400); });
