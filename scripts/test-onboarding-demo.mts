// One-command proof for the first-run example (steps project to yours): the project page, the form, the board cards, the tour.
//   npx tsx scripts/test-onboarding-demo.mts
// Everything runs in a temporary home on port 8963 (never the real ~/.aide). It needs Python 3, Node and Google Chrome (headless).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import WebSocket from "ws";
import { checkTour } from "../src/tour/check.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CC = join(ROOT, "command-center");
// two runs at the same time must not share a Chrome or a server
const freePort = () => new Promise<number>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });
const PORT = Number(process.env.DEMO_TEST_PORT ?? await freePort());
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
  const env = { ...process.env, HOME, AIDE_HOME, CC_DIR: CC, AIDE_RUNNING_FILE: "", CC_DATA: join(HOME, "ccdata"), CC_NO_REFRESH: "1", AIDE_URL: "http://127.0.0.1:9" };
  const seed = spawnSync("python3", ["-m", "cc.fundraising", "seed", "--home", AIDE_HOME, "--data", env.CC_DATA], { cwd: CC, env, encoding: "utf8" });
  ok(seed.status === 0, "the example project seeds into a temp home", seed.stderr);
  const srv = spawn("python3", ["-m", "cc.server", "--port", String(PORT)], { cwd: CC, env, stdio: "ignore" });
  kids.push(srv);
  for (let i = 0; i < 50; i++) { try { if ((await get("/api/fundraising/state")).ok) break; } catch {} await sleep(200); }

  // ---- 1. the pages
  for (const step of ["apply", "fill", "dash", "tour"]) {
    const r = await get(`/demo/apply?step=${step}`), t = await r.text();
    ok(r.status === 200 && /Y Combinator application \(example\)/.test(t) && /Not the real site\. Nothing is sent\./.test(t) && /Example: made-up founder/.test(t), `GET /demo/apply?step=${step} is the example form`);
    ok(!HANGUL.test(t) && !/<form|<input|method=/i.test(t), `step=${step} page has no Korean and nothing that could send`);
  }
  ok((await get("/demo/nothing")).status === 404, "other /demo files are not served");
  const sigJs = await get("/demo/signals.js");
  ok(sigJs.status === 200, "GET /demo/signals.js");

  // ---- 2. the signal logic: Fix, Ignore and Fix all only cut or reword
  await import(join(CC, "cc/demo/signals.js"));
  const S = (globalThis as any).DemoSignals;
  const state = await (await get("/api/fundraising/state")).json();
  const F = S.facts(state);
  ok(F.live > 5, "the form reads the profile from /api/fundraising/state", `live rows ${F.live}`);
  for (const key of ["make", "idea"]) {
    const segs = key === "make" ? S.makeAnswer(F) : S.ideaAnswer();
    const before = S.textOf(segs, {}), after = S.textOf(segs, S.fixAll(segs, {}));
    ok(after !== before && after.length < before.length, `Fix all changes the ${key} answer and makes it shorter`);
    ok(S.newFacts(before, after).length === 0, `Fix all on the ${key} answer adds no new fact`, S.newFacts(before, after).join(","));
    ok(!/[\u2014]/.test(after) && !/seamlessly|passionate|fragmented/i.test(after), `Fix all removes the signals from the ${key} answer`);
  }

  // ---- 3. the example board cards on the real board
  ok((await board()).filter((c) => /^demo-/.test(c.id)).length === 0, "the board starts without example cards");
  // someone else's lines must come through every phase untouched, also a line separator inside a text
  const tasksFile = join(AIDE_HOME, "tasks.jsonl"), theirs = JSON.stringify({ id: "own-1", at: "2020-01-01T00:00:00.000Z", status: "done", role: "PM", goal: "Theirs \u2028 stays", summary: "ok" }) + "\n";
  writeFileSync(tasksFile, theirs);
  const LANES: Record<string, string[]> = { run: ["running", "running"], ask: ["running", "mine/answer"], mark: ["running", "running"], half: ["mine/check", "running"], review: ["mine/check", "mine/check"], end: ["mine/check", "mine/check"] };
  const demoCards = async () => (await board()).filter((c) => /^demo-/.test(c.id)).sort((a, b) => a.id.localeCompare(b.id));
  const laneOf = (c: any) => c.lane + (c.need ? `/${c.need}` : "");
  let cards: any[] = [];
  for (const [phase, want] of Object.entries(LANES)) {
    await post("/api/demo/board", { phase });
    cards = await demoCards();   // read once, right after the answer: the board must be ready by then
    ok(JSON.stringify(cards.map(laneOf)) === JSON.stringify(["mine/check", ...want]), `${phase}: Applier finished, Coder ${want[0]}, Designer ${want[1]}`, JSON.stringify(cards.map(laneOf)));
    ok(cards.map((c) => c.goal).join("|") === "Fill the YC application|Find the AI signals|Design how they are marked", `${phase}: the cards have the design's words`);
    ok(cards.every((c) => !HANGUL.test(`${c.goal} ${c.chip} ${String(c.summary).split("\u00a7")[0]}`)), `${phase}: no Korean on the cards`);
    if (phase === "ask") ok(cards[2].ask?.question === "How should I mark an AI signal in your answer?" && cards[2].ask?.context === "I can color the words, or put a line under them." && !cards[2].ask?.yes, "ask: the Designer's question, with no answer buttons", JSON.stringify(cards[2].ask));
  }
  // the Designer's words follow the user's answer
  mkdirSync(join(AIDE_HOME, "me"), { recursive: true });
  for (const [mark, want, not] of [["color", /color/i, /underlin/i], ["underline", /underlin/i, /colou?r/i]] as const) {
    writeFileSync(join(AIDE_HOME, "me", "first-run.json"), JSON.stringify({ step: "build", view: "both", mark }));
    await post("/api/demo/board", { phase: "review" });
    const said = String((await demoCards())[2].summary);
    ok(want.test(said) && !not.test(said), `after "${mark}" the Designer's finished card says ${mark}`, said);
  }
  rmSync(join(AIDE_HOME, "me", "first-run.json"));
  const bp = await (await get("/api/work-board")).json();
  ok(bp.projects.some((p: any) => p.id === "demo-command-center" && p.name === "Command Center") && bp.projects.some((p: any) => p.name === "Program Apply"), "the board tabs are named Command Center and Program Apply");
  // what a user can press on an example card leaves with it
  await post("/api/work-board/later", { op: "add", title: "x", source: "demo-coder", project: "demo-command-center" });
  await post("/api/demo/board", { phase: "ask" });
  await post("/api/work-board/act", { task: "demo-designer", what: "seen" });
  await post("/api/demo/board", { phase: "review" });
  ok((await demoCards()).every((c) => laneOf(c) === "mine/check"), "a skipped question does not hide the finished card later");
  await post("/api/demo/board", { phase: "clear" });
  const after = await (await get("/api/work-board")).json(), extra = await (await get("/api/work-board/extra")).json();
  ok((await demoCards()).length === 0 && !after.projects.some((p: any) => p.id === "demo-command-center"), "clear: the example cards and project are gone");
  ok(extra.later.length === 0 && extra.backlog.length === 1, "clear: nothing of the example is left in Later, the project's own backlog stays");
  ok(readFileSync(tasksFile, "utf8") === theirs, "clear: other task lines are byte for byte the same");
  const bad = await fetch(BASE + "/api/demo/board", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phase: "x" }) });
  ok(bad.status === 400, "an unknown phase is refused");

  // ---- 4. the pages in a real (headless) Chrome, and Fix / Ignore / Fix all while the tour runs
  const dir = mkdtempSync(join(tmpdir(), "aide-demo-chrome-"));
  // a test Chrome of its own: its own port (not the user's) and its own temporary profile folder
  const port = String(process.env.DEMO_TEST_CDP ?? await freePort());
  const chrome = spawn(CHROME, ["--headless=new", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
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

  // the project page and the board, embedded as the welcome page shows them
  const waitFor = async (expr: string, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await ev(`!!(${expr})`).catch(() => false)) return true; return false; };
  await cdp("Page.enable");
  await cdp("Page.navigate", { url: `${BASE}/?all&embed=1#svc=fundraising/programs` });
  ok(await waitFor("document.querySelector('#fr-pane #fr-collected')"), "project: the Programs page opens");
  ok((await ev("document.querySelector('#fr-side').innerText.split('\\n').filter(Boolean).join('|')")) === "Program Apply|Startup programs|Application material|Agents|2|Skills", "project: the side panel is Program Apply with Skills");
  await ev("location.hash='#svc=fundraising/material'");
  ok(await waitFor("document.querySelectorAll('#fr-profile .fr-row').length === 13"), "project: the memory page shows the twelve facts and the rule");
  await ev("location.hash='#svc=fundraising/skills'");
  ok(await waitFor("document.querySelectorAll('#fr-skills .fr-sk').length === 3 && !document.querySelector('.fr-sk.hot')"), "project: three skills, none lit yet");
  ok(await waitFor("document.querySelector('#fr-skill-0').classList.contains('hot')", 5000), "project: then Let's apply this lights up");
  // the first answer of Later and Backlog is lost on purpose: the page asks again by itself
  const { result: { identifier } } = await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "const f=fetch;let n=0;window.fetch=(u,o)=>/work-board.extra/.test(String(u))&&!n++?Promise.reject(new Error('lost')):f(u,o);window.__got=[];addEventListener('message',e=>__got.push(e.data))" });
  await cdp("Page.navigate", { url: "about:blank" }); await sleep(200);
  await post("/api/demo/board", { phase: "run" });
  await cdp("Page.navigate", { url: `${BASE}/?all&embed=1#svc=cc/work` });
  ok(await waitFor("document.querySelectorAll('.bd-col.run .wc').length === 2 && document.querySelector('.bd-col.mine .wc[data-wid=demo-applier]')"), "board: two cards in progress, the Applier's finished one beside them");
  ok(await waitFor("document.querySelector('#wb-tabs').innerText.replace(/\\n/g,'|') === 'Command Center1|Program Apply'", 3000), "board: a lost Later and Backlog answer is asked for again", await ev("document.querySelector('#wb-tabs').innerText.replace(/\\n/g,'|')"));
  ok((await ev("document.querySelectorAll('.wc .wc-ex').length")) === 3 && (await ev("document.querySelector('.wc .wc-ex').textContent")) === "Example", "board: every example card says Example");
  const see = async (phase: string, expr: string, name: string) => {
    await ev(`window.__t=0;(()=>{const t0=performance.now(),i=setInterval(()=>{if(${expr}){__t=performance.now()-t0;clearInterval(i)}},10)})()`);
    const t0 = Date.now(); await post("/api/demo/board", { phase }); const made = Date.now() - t0;
    const seen = await waitFor("window.__t", 7000), late = Math.round((await ev("window.__t")) - made);
    ok(seen && late < 500, `board: ${name}, ${late} ms after the answer`, `late ${late}`);
  };
  await see("ask", "!/Answer/.test(document.querySelector('.bd-col.mine .wc[data-wid=demo-designer]')?.innerText ?? 'Answer') && /Aide is asking you/.test(document.querySelector('.bd-col.mine').innerText) && /How should I mark/.test(document.querySelector('.bd-col.mine').innerText)", "the Designer waits with its question");
  await see("mark", "document.querySelectorAll('.bd-col.run .wc').length === 2", "both are building again");
  await see("half", "document.querySelector('.bd-col.mine .wc[data-wid=demo-coder]') && document.querySelector('.bd-col.run .wc[data-wid=demo-designer]')", "the Coder is done first");
  await see("review", "document.querySelectorAll('.bd-col.mine .wc[data-wid=demo-coder]').length === 1 && document.querySelectorAll('[data-wbact=demo-tour]').length === 1 && document.querySelector('.wc[data-wid=demo-designer] [data-wbact=demo-tour]')", "both wait, one Tour, on the Designer's card");
  ok((await ev("document.querySelector('#wb-today').textContent")) === "0 done today", "board: the example is not counted as done today");
  await ev("document.querySelector('[data-wbact=demo-tour]').click()"); await sleep(100);
  ok((await ev("JSON.stringify(__got)")) === JSON.stringify([{ source: "aide-demo", type: "tour", id: "demo-designer" }]), "board: Tour tells the welcome page", await ev("JSON.stringify(__got)"));
  ok((await ev("localStorage.getItem('cc-svc') + '|' + localStorage.getItem('cc-wb-tab')")) === "null|null", "embed: the user's own place in Command Center is not changed");
  ok(!HANGUL.test(await ev("document.body.innerText")), "board: no Korean on the page");
  await see("clear", "document.querySelectorAll('.wc[data-wid]').length === 0", "the cards leave");
  await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  // inside another page the form has no pill of its own
  await cdp("Page.navigate", { url: `${BASE}/demo/signals.js` }); await sleep(300);
  await ev(`(()=>{const f=document.createElement('iframe');f.src='/demo/apply?step=apply';document.body.append(f);window.__f=f})()`);
  ok(await waitFor("__f.contentWindow.__demo?.done && __f.contentWindow.getComputedStyle(__f.contentDocument.querySelector('#pill')).display === 'none'"), "form: framed, it shows no pill");

  // apply: the whole form on one screen
  await open("apply");
  let m = await ev(`(()=>{const a=document.querySelector('#hd').getBoundingClientRect(),b=document.querySelector('.sub').getBoundingClientRect();return {top:a.top,bottom:b.bottom,h:innerHeight}})()`);
  ok(m.top >= 0 && m.bottom <= m.h, "apply: all twelve questions of the empty form are on screen at once", JSON.stringify(m));
  ok(await ev("[...document.querySelectorAll('.in')].filter(e=>e.textContent.trim()).map(e=>e.textContent.trim()).join('|')") === "Choose one\u25be|YesNo|Choose fileNo file chosen|Choose fileNo file chosen", "apply: nothing is filled in yet");
  // fill: twelve boxes, one after another; the video is left for the founder
  await open("fill", "&tour=0&name=Sam");
  const evs = await ev("window.__demo.events.filter(e=>e.type==='fill-progress').map(e=>e.n+'/'+e.total)");
  ok(evs[0] === "0/12" && evs.at(-1) === "11/12" && evs.every((e: string, i: number) => !i || [0, 1].includes(parseInt(e) - parseInt(evs[i - 1]))), "fill: reports how many boxes are filled, 0 of 12 to 11 of 12 (the video stays empty)", evs.join(","));
  ok(await ev("(()=>{const r=document.querySelector('#q12').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()"), "fill: the box that is filled is on screen, also the last one");
  const quick = await ev("['q1','q3','q2','q5','q7','q6','q11','q10','q12'].map(i=>document.querySelector('#'+i+' .in').textContent.trim()).join('|')");
  ok(quick === "Kilnbook|kilnbook.example|Booking and kiln scheduling for pottery studios|Portugal\u25be|YesNo|46 paying studios|Choose filekilnbook-deck.pdf|Choose fileNo file chosen|Sam", "fill: the quick answers, the deck and the user's own name are in, and the video is not", quick);
  ok(await ev("document.querySelector('#q7 .rd.on').textContent === 'Yes' && document.querySelectorAll('.in.fill').length === 11 && document.querySelector('.sub').disabled"), "fill: eleven of the twelve are filled and Submit stays off")
  // what the form says it asks for is what is drawn on it (Aide says these numbers)
  await open("apply");
  const counted = await ev("JSON.stringify(window.__demo.asks)"), drawn = await ev(`(()=>{const q=[...document.querySelectorAll('.q')],n={total:q.length,text:0,dropdown:0,yesno:0,file:0};for(const e of q){const t=e.querySelector('.in').textContent;if(/Choose file/.test(t))n.file++;else if(/Choose one/.test(t))n.dropdown++;else if(e.querySelectorAll('.rd').length===2)n.yesno++;else n.text++}return JSON.stringify(n)})()`);
  ok(counted === drawn && JSON.parse(drawn).total === 12, "apply: the count of the form is the count of its boxes", `${counted} / ${drawn}`);
  await open("dash");
  ok(await ev("!!document.querySelector('#dash.ring') && !document.querySelector('.ebar')"), "dash: the long dash is ringed and no dead Shorter / Rewrite / Sources buttons are drawn");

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
    // a press on a moving target misses it: the form scrolls for up to half a second after a press
    for (let was = "", i = 0; i < 40; i++) { const at = await ev2(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}),b=e&&e.getClientRects()[0];return b?b.left+","+b.top:""})()`); if (at && at === was) break; was = at; await sleep(70); }
    // words that run over two lines: the middle of the first one, not of the box around both
    const r = await ev2(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const b=e.getClientRects()[0];return {x:b.left+b.width/2,y:b.top+Math.min(b.height/2,12)}})()`);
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
  ok(a.left === 1 && /seamlessly streamlines/.test(a.text), "Ignore works during the tour: the sentence stays, one signal is left", `${a.left} left: ${a.text}`);
  await click2("#q4 .bt.fix");
  a = await sigs("make");
  ok(a.left === 0 && /^Kilnbook makes booking for pottery studios: classes/.test(a.text) && !/In short/.test(a.text), "Fix all works during the tour", a.text);
  const fixedIgnoredFree = S.newFacts(orig, a.text);
  ok(fixedIgnoredFree.length === 0, "Fix all adds no new fact", fixedIgnoredFree.join(","));
  await click2("#q8 .bt.fix");
  const idea = await sigs("idea");
  ok(idea.left === 0 && idea.text === "Lena lost 5 hours every Sunday matching bookings to kiln firings. 22 of the 30 studio owners she called did the same by hand.", "Fix all on the Idea answer only cuts and rewords", idea.text);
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
