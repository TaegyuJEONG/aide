// The preview of the first run (scripts/preview/run.mts and shell.html), started as a person starts it and used in a real
// Chrome that shows no window, with mouse events. It runs on free ports (VS_TEST_PORT, VS_TEST_CHROME_PORT).
//   - a second Fix opens and lights the changed page again
//   - the card says the line and shows the row of the phase the job is in
//   - Command Center still answers after "Replay"
//   - the shell says Claude Code is a stand-in and suggests the words of each phase
//   - no Mac pop-up stand-in is left behind by fast clicks, a late timer or "Replay"
//   - the two sides that write first-run.json wait for each other
//   npx tsx scripts/test-first-run-preview.mts
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
const freePort = () => new Promise<number>((d) => { const x = createServer(); x.listen(0, "127.0.0.1", () => { const q = (x.address() as any).port; x.close(() => d(q)); }); });

let failed = 0;
const ok = (name: string, cond: boolean, more = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${more && !cond ? ` (${more})` : ""}`); if (!cond) failed++; };
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.VS_TEST_PORT ?? await freePort()), CPORT = Number(process.env.VS_TEST_CHROME_PORT ?? await freePort());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => Promise<boolean> | boolean, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await f()) return true; return false; };
const root = mkdtempSync(join(tmpdir(), "first-run-preview-test-"));

// ---------- the preview, and a browser on it
const preview = spawn(process.execPath, ["--import", "tsx", "scripts/preview/run.mts", "--port", String(PORT)], { cwd: REPO, env: { ...process.env, VS_FIRST_RUN_PACE: "0.2" }, stdio: ["ignore", "pipe", "pipe"] });
let out = "";
preview.stdout.on("data", (d) => (out += d)); preview.stderr.on("data", (d) => (out += d));
const browser = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--mute-audio", "--use-mock-keychain", "--no-first-run", "--no-default-browser-check", "--disable-extensions", `--user-data-dir=${join(root, "chrome")}`, `--remote-debugging-port=${CPORT}`, "about:blank"], { stdio: "ignore" });
process.on("exit", () => { try { preview.kill("SIGTERM"); } catch {} try { browser.kill(); } catch {} });
ok("the preview starts", await until(() => out.includes("first-run preview:")), out);
const BASE = `http://127.0.0.1:${PORT}`;
const get = async (p: string) => (await fetch(BASE + p)).json() as Promise<any>;
const post = async (p: string, body: unknown) => (await fetch(BASE + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
const state = () => get("/state");
const job = async () => (await get("/api/firstrun")).job;
const press = (body: object) => post("/api/firstrun", { job: body });
const say = (text: string) => post("/act", { say: text });
/** The "your things" step, as Command Center's page presses it */
const things = (text: string) => post("/api/fundraising/press", { do: "things", id: "all", text });
/** "Skip the rest" under the open question of the application material */
const leaveQuestions = async () => post("/api/fundraising/press", { do: "material", id: (await job()).ask.id, text: "skip the rest" });

let target: any;
await until(async () => { try { target = (await (await fetch(`http://127.0.0.1:${CPORT}/json`)).json() as any[]).find((x) => x.type === "page"); } catch {} return !!target; });
const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map<number, (m: any) => void>(), errors: string[] = [];
let n = 0;
ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id) waiting.get(m.id)?.(m); else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
await new Promise((r) => { ws.onopen = r; });
const cdp = (method: string, params: object = {}) => new Promise<any>((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expression: string) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
await cdp("Page.enable"); await cdp("Runtime.enable"); await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await cdp("Page.navigate", { url: BASE + "/?tools=1" }); // the walk's own buttons (Replay)
await until(async () => !!(await js("!!document.querySelector('#go')")));
/** A real mouse click, or several as fast as they can be sent, on the button with these words */
async function click(label: string, times = 1): Promise<boolean> {
  let at: any;
  const found = await until(async () => !!(at = await js(`(()=>{const b=[...document.querySelectorAll("button")].find(b=>(b.textContent||b.getAttribute("aria-label"))===${JSON.stringify(label)}&&b.getClientRects().length);if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`)), 8000);
  if (!found) return false;
  for (let i = 1; i <= times; i++) {
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: i });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: i });
  }
  return true;
}
const veil = () => js("document.querySelector('#veil').hidden?'':document.querySelector('#veil').innerText") as Promise<string>;
const veilHas = (words: string) => until(async () => (await veil()).includes(words), 8000);
// (after "Replay" the welcome page may ask for the microphone itself: that pop-up has an open question, so it stays)
const noVeil = async () => { await sleep(1500); const v = await veil(); return v === "" || ((await state()).ask?.what === "microphone" && v.includes("access the microphone")); };
await click("Start");

// ---------- the Mac's pop-ups (the pop-up's question is noted to the second: a new one waits for the next second)
const ask = async (what: string) => { await sleep(1100); await post("/api/firstrun/ask", { ask: what }); };
const again = async () => { await click("Replay", 2); await sleep(900); };
await ask("microphone"); await veilHas("microphone"); await click("Don't Allow", 3);
ok("Don't Allow, clicked fast: no pop-up is left", await noVeil(), await veil());
await ask("microphone"); await veilHas("microphone"); await click("Allow", 3);
ok("Allow, clicked fast: no pop-up is left", await noVeil(), await veil());
await again();
await ask("accessibility"); await veilHas("accessibility features"); await click("Deny", 3);
ok("Deny, clicked fast: no pop-up is left", await noVeil(), await veil());
await ask("accessibility"); await veilHas("accessibility features"); await click("Open System Settings", 3); await veilHas("Privacy & Security");
await click("Close without turning it on", 3);
ok("Close without turning it on, clicked fast: no pop-up is left", await noVeil(), await veil());
await ask("accessibility"); await click("Open System Settings", 2); await veilHas("Privacy & Security"); await click("Aide", 3);
ok("the switch, clicked fast: no pop-up is left", await noVeil(), await veil());
await ask("screen"); await click("Open System Settings", 2); await veilHas("Privacy & Security"); await click("Aide", 3); await veilHas("Quit & Reopen"); await click("Later", 3);
ok("Later, clicked fast: no pop-up is left", await noVeil(), await veil());
await again();
await ask("screen"); await click("Open System Settings", 2); await veilHas("Privacy & Security"); await click("Aide", 3); await veilHas("Quit & Reopen"); await click("Quit & Reopen", 3);
ok("Quit & Reopen, clicked fast: no pop-up is left", await noVeil(), await veil());
await again();
await ask("screen"); await click("Open System Settings"); await veilHas("Privacy & Security"); await click("Aide");
await click("Replay"); // before the pop-up's own delay is over
ok("Replay right after the switch: the late pop-up is never drawn", await noVeil(), await veil());
await ask("screen"); await click("Open System Settings"); await veilHas("Privacy & Security"); await click("Aide");
await post("/act", { allow: "screen" }); // answered somewhere else while the pop-up was on its way
ok("answered elsewhere: the late pop-up is never drawn", await noVeil(), await veil());
await ask("screen"); await click("Open System Settings"); await veilHas("Privacy & Security");
await post("/act", { reset: 1 });
ok("the question is gone: the Settings window goes too", await noVeil(), await veil());

// ---------- what is real
await click("What is real").catch(() => false);
const real = await js("[...document.querySelectorAll('#real tr')].map(r=>r.cells[0].textContent+'='+r.cells[1].textContent).join(';')") as string;
ok("steps 1 and 2 are called Partly real, and the last one says its results are played", ["1. Voice=Partly real", "2. Name=Partly real", "7. Your own start=Played"].every((w) => real.includes(w)), real);

// ---------- "Tell me" on the finished card tells it in words, and the Tour still waits
await post("/api/firstrun", { step: "yours", view: "ready" });
await until(async () => (await state()).buttons.some((b: any) => b.id === "tell"));
await post("/act", { button: "tell" });
ok("Tell me: the change in words, and no tour is started", await until(async () => { const s = await state(); return s.line.startsWith("The Coder made a count") && s.place === "yours/ready"; }, 9000), JSON.stringify([(await state()).place, (await state()).line]));

// ---------- the last step
const overview = async () => (await fetch(BASE + "/api/overview").catch(() => null))?.status;
ok("Command Center answers after Replay", (await overview()) === 200, String(await overview()));
await post("/api/firstrun", { step: "start", view: "pick" });
await until(async () => (await state()).place === "start/pick");
const shown = () => js("({open:!document.querySelector('#other').hidden,src:document.querySelector('#other').getAttribute('src')||'',words:document.querySelector('#typed').placeholder,stand:document.querySelector('#stand').textContent})") as Promise<any>;
const row = async () => (await state()).activity.map((a: any) => a.title).join(" | ");
/** The card while the job is at this phase: its line must be the phase's and its row too, as soon as the line before it is over */
async function card(phase: string, title: string) {
  const reached = await until(async () => (await job())?.phase === phase);
  let j: any;
  const right = await until(async () => { j = await job(); const s = await state(); return s.line === j.say && s.activity[0]?.title === title; }, 12000); // the line waits for the one before it
  ok(`${j?.kind}/${phase}: the card says this phase's line and row`, reached && right, `${(await state()).line} / ${await row()} / job says ${j?.say}`);
}
const suggests = async (words: string) => {
  const hit = await until(async () => (await shown()).words.includes(`"${words}"`), 6000), s = await shown();
  ok(`the shell suggests "${words}" and calls Claude Code a stand-in`, hit && /Claude Code is a stand-in.*always (?:plays )?the same sample result/.test(s.stand), `${s.words} / ${s.stand}`);
};
/** The sample's GitHub sign-in: asked on the card, answered in the pop-up the walk draws for it */
async function signGithub() {
  await press({ do: "reach", id: "github", text: "open" });
  await until(async () => (await state()).ask?.what === "github");
  await post("/act", { allow: "github" });
}
const project = async (name: string) => press({ do: "project", cwd: (await job()).projects.find((p: any) => p.name === name).cwd });
const changed = () => until(async () => { const s = await shown(), site = (await state()).site; return !!site?.show && !!site.text && s.open && s.src.includes("aide="); }, 12000);
async function fix(end: "undo" | "keep", time: number) {
  await press({ do: "start", kind: "fix" });
  await card("which", "Waiting for you to attach a project");
  await suggests("PRD Writer");
  await project("soup-shelf");
  if (time === 1) {
    await card("connect", "Waiting for you to connect GitHub");
    await suggests("Yes, sign in.");
    await signGithub();
  }
  if (await until(async () => ["suggest", "words", "next"].includes((await job())?.phase), 15000) && (await job()).phase === "suggest") {
    await card("suggest", "Waiting for your yes to these agents");
    await suggests("Create them.");
    await post("/act", { button: "say:Create them" });
  }
  await until(async () => (await job())?.phase !== "suggest" && !!(await job())?.phase);
  await card("words", "Waiting for you to ask");
  await say("Search can't find the rice bowl recipe.");
  await card("look", "Waiting for you to keep or undo it");
  const seen = await changed();
  ok(`fix ${time}: the changed page is opened and lit`, seen, JSON.stringify([await shown(), (await state()).site]));
  await suggests("Keep it.");
  await press({ do: end });
  await card("next", "Waiting for the next step");
}
await fix("undo", 1);
await press({ do: "again" });
ok("back at the picks the opened page is let go", await until(async () => !(await state()).point && !(await state()).site && !(await shown()).open, 6000), JSON.stringify([await shown(), (await state()).point]));
ok("back at the picks the row asks for a pick", await until(async () => (await row()).startsWith("Waiting for your pick"), 8000), await row());
await fix("keep", 2);
await press({ do: "again" });
await until(async () => !(await job())?.kind);

await press({ do: "start", kind: "build" });
ok("build: on top of Aide without asking which way", await until(async () => (await job())?.where === "inside"), String((await job())?.where));
await card("words", "Waiting for your idea");
await suggests("A flat finder.");
await say("A tab for content ideas.");
await card("add", "Waiting for your first idea");
await suggests("New idea: five quick soups");
await say("New idea: five quick soups");
await card("done", "Added your card");

await press({ do: "again" });
await until(async () => !(await job())?.kind);
await press({ do: "start", kind: "apply" });
await card("which", "Waiting for you to pick a project");
await project("soup-shelf");
await card("things", "Getting your things ready");
await suggests("Yes, look for them.");
/** The pop-ups of the walk (folders, GitHub) are answered with yes while this waits */
const allowing = (f: () => Promise<boolean>, ms = 60000) => until(async () => { const a = (await state()).ask; if (a) await post("/act", { allow: a.what }); return f(); }, ms);
await things("yes");
ok("the things are found after a yes", await allowing(async () => (await job())?.phase === "latest"), String((await job())?.phase));
await things("latest");
await card("missing", "Waiting for you to show me the rest");
await things("skip");
// the application material: the questions first, one at a time, then "ready"; only then a program
await card("material", "Waiting for your answer");
await suggests("Skip the rest.");
await leaveQuestions();
await card("material-ready", "Your application material is ready");
await suggests("Choose a program.");
await press({ do: "answer", id: "ready", text: "choose" });
await card("program", "Waiting for you to pick a program");
ok("the shortlist that comes with Aide is there", (await job()).programs.length >= 5);
await press({ do: "program", id: (await job()).programs[0].id });
ok("apply reaches the program's form", await until(async () => ["signin", "filling", "ask", "ready"].includes((await job())?.phase), 30000), String((await job())?.phase));
await until(async () => (await job())?.phase === "signin", 15000);
await card("signin", "Waiting for you to sign in");
await post("/act", { button: "web:signin" });
ok("after the user's sign-in Aide fills and asks", await until(async () => (await job())?.phase === "ask", 30000), String((await job())?.phase));
await suggests("None yet, this is a sample answer.");
await press({ do: "stop" });

// ---------- the jump, and the end
await post("/act", { jump: "start" });
ok("the jump is at the last page, allowed and named", await until(async () => { const v = await get("/api/firstrun"); return v.step === "start" && v.name === "Sam" && v.perms.screen === true && !v.job; }));
await say("In soup shelf, make the title bigger");
await card("connect", "Waiting for you to connect GitHub"); // a new home again
await signGithub();
await until(async () => (await job())?.phase === "suggest", 15000);
await post("/act", { button: "say:Create them" });
await card("look", "Waiting for you to keep or undo it");
ok("the card has Keep it and Undo it", (await state()).buttons.map((b: any) => b.id).join() === "keep,undo");
await post("/act", { button: "keep" });
await card("next", "Waiting for the next step");
ok("after the choice the welcome page is in front again", await until(async () => !(await state()).point && !(await state()).site?.show));
await press({ do: "again" });
await until(async () => !(await job())?.kind);
await say("In soup shelf, make the title bigger");
ok("a second change waits for the choice too", await until(async () => (await job())?.phase === "look"), String((await job())?.phase));
await post("/act", { button: "undo" });
ok("... and is taken back", await until(async () => (await job())?.phase === "next" && (await job()).steps?.at(-1)?.state === "undone"), JSON.stringify((await job())?.steps));
const review = async () => (await get("/api/work-board")).cards.filter((c: any) => c.lane === "mine").length;
ok("on the board neither the kept change nor the undone one waits for a look: the user has decided", await until(async () => (await review()) === 0), String(await review()));
// ---------- the bar at the foot of Command Center, in the smallest window: it covers nothing Aide speaks of
await click("What is real"); // its list was opened above, and would lie over the page
await cdp("Emulation.setDeviceMetricsOverride", { width: 1024, height: 576, deviceScaleFactor: 1, mobile: false });
const inside = (code: string) => js(`(()=>{const w=document.querySelector("#frame").contentWindow,d=w.document;const box=e=>{const r=e?.getBoundingClientRect();return r&&r.height?{top:r.top,bottom:r.bottom,left:r.left,width:r.width}:null};return (${code})})()`) as Promise<any>;
/** A real mouse click on a button inside Command Center */
async function clickIn(label: string, among = "button"): Promise<boolean> {
  let at: any, last = ""; // where it stands still, and nothing of the shell lies over it
  if (!(await until(async () => { await sleep(120); const was = last; last = JSON.stringify(at = await inside(`(()=>{const f=document.querySelector("#frame").getBoundingClientRect(),b=[...d.querySelectorAll(${JSON.stringify(among)})].find(b=>b.textContent.trim().startsWith(${JSON.stringify(label)})&&b.getClientRects().length);if(!b)return null;const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return b.contains(d.elementFromPoint(x,y))&&document.elementFromPoint(f.left+x,f.top+y)?.id==="frame"?{x:f.left+x,y:f.top+y}:null})()`)) ?? ""; return !!at && last === was; }, 8000))) return false;
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
  return true;
}
await press({ do: "again" });
await until(async () => !(await job())?.kind);
/** Apply, up to the list of programs: the project, then none of one's own files */
async function toPrograms() {
  await press({ do: "start", kind: "apply" });
  await until(async () => (await job())?.phase === "which");
  await project("soup-shelf");
  await until(async () => (await job())?.phase === "things");
  await things("no");
  await until(async () => (await job())?.phase === "missing");
  await things("skip");
  await until(async () => ["material", "material-ready"].includes((await job())?.phase), 20000);
  if ((await job()).phase === "material") await leaveQuestions();
  await until(async () => (await job())?.phase === "material-ready", 20000);
  await press({ do: "answer", id: "ready", text: "choose" });
  await until(async () => (await job())?.phase === "program", 20000);
}
// apply from the three starts stays in the page: each program is a row with its own "Start application", the form opens in
// Aide's browser (no side panel), and "just practice" has no form to open: the answers are kept and the job is done
const rows = '[...d.querySelectorAll(".fr-prog")].map(box).filter(r=>r&&r.top>=(box(d.querySelector("aside.side"))?.bottom??0)-1).length';
await toPrograms();
ok("Which program?: at least four programs stand on the page, with no bar over them", await until(async () => (await inside(rows)) >= 4 && !(await inside('box(d.querySelector("#first-bar"))')), 9000), String(await inside(rows)));
await press({ do: "program", id: (await job()).programs[0].id });
ok("the page says where the program's form is open, with no bar over it", await until(async () => /Aide has this form open in its own browser/.test(await inside('d.querySelector("#fr-pane")?.innerText??""')) && !(await inside('box(d.querySelector("#first-bar"))')), 20000), String(await inside('d.querySelector("#fr-pane")?.innerText??""')));
await press({ do: "stop" });
await press({ do: "again" });
await until(async () => !(await job())?.kind);
await press({ do: "start", kind: "apply" });
await until(async () => (await job())?.phase === "which");
await post("/act", { button: "say:None of these" });
ok("None of these can be pressed on the card, and Aide asks for the name", await until(async () => (await job())?.ask?.id === "company_name", 9000), JSON.stringify((await job())?.ask));
await press({ do: "again" });
await until(async () => !(await job())?.kind);
await toPrograms();
await press({ do: "program", id: "" });
ok("Just practice keeps the answers and says nothing was sent", await until(async () => (await job())?.phase === "done" && /keep your answers for later\. Nothing was sent/.test((await job()).say), 20000), JSON.stringify(await job()));
await press({ do: "again" });
await until(async () => !(await job())?.kind);
await say("Make me a tab for my content ideas");
await until(async () => (await job())?.phase === "made", 20000);
ok("the new tab: the header cuts through no row above the cards", await until(async () => await inside('(()=>{const l=box(d.querySelector("#svc-body .plist")),h=box(d.querySelector("aside.side"));return !!l&&!!h&&l.top>h.bottom&&![...d.querySelectorAll("#svc-body *")].some(e=>{const r=box(e);return r&&r.bottom-r.top>20&&r.bottom-r.top<120&&r.top<h.bottom-1&&r.bottom>h.bottom+1})})()'), 9000));
await press({ do: "again" });
await until(async () => !(await job())?.kind);
// an app of its own: its page comes up by itself, and again by Open in the panel of its card
await say("An app of its own that counts my candle stock");
const appPage = async () => { const p = (await state()).point; return !!p && /^\/made\/made\d+\/index\.html$/.test(p.url) && /<h1>Candle stock<\/h1>/i.test(await (await fetch(BASE + p.url)).text()) ? p : null; };
ok("an app of its own is made, and its page opens", await until(async () => (await job())?.phase === "made" && !!(await appPage()), 20000), JSON.stringify([await job(), (await state()).point]));
ok("back in Command Center its card is open, with an Open button in the panel", (await click("\u2190 Back to Welcome to Aide")) && await until(async () => await inside('/Candle stock/i.test(d.querySelector("#wb-side:not([hidden])")?.innerText??"")&&!!box(d.querySelector("#wb-side [data-own-open]"))'), 15000), String(await inside('d.querySelector("#wb-side")?.innerText??""')));
ok("Open in the panel is pressed, and the app's page is in front again", (await clickIn("Open", "#wb-side [data-own-open]")) && await until(async () => (await appPage())?.asked === true && await js("!document.querySelector('#other').hidden&&/Candle stock/i.test(document.querySelector('#other').contentDocument?.body?.innerText??'')"), 9000), JSON.stringify([(await state()).point, await js("document.querySelector('#other').src")]));
await click("\u2190 Back to Welcome to Aide");
await press({ do: "again" });
await until(async () => !(await job())?.kind);
await say("In soup shelf, make the title bigger");
await until(async () => (await job())?.phase === "look");
// a continued project is on its own tab: its card is opened from the work board
const cardId = async () => (await job()).card || (await job()).id;
await inside('(w.svcGo("cc","work"),1)');
const id = await cardId();
await until(async () => { await inside('(w.wbRefresh(),1)'); return !!(await inside(`!!d.querySelector('#v-work .wc[data-wid="${id}"]')`)); }, 15000);
await inside(`(w.wbSide("${id}",true),1)`);
const panel = () => inside('d.querySelector("#wb-side:not([hidden])")?.innerText??""') as Promise<string>;
ok("the open panel is the card of this change", await until(async () => (await panel()).includes("I made the title bigger."), 15000), await panel());
await press({ do: "keep" });
ok("... and says kept once it is kept", await until(async () => /You kept it/.test(await panel()), 15000), await panel());
ok("Undo names the change it takes back", await until(async () => await inside('[...d.querySelectorAll("#first-bar button")].some(b=>/^Undo: .*title/.test(b.textContent))'), 3000), String(await inside('d.querySelector("#first-bar").innerText')));
ok("the user's words stand once in the panel", !/What Aide called it/.test(await panel()), await panel());
ok("a kept change's page can be opened from the panel, as soon as the board has it as done", await until(async () => await inside('!!box(d.querySelector("#wb-side [data-own-open]"))'), 6000), await panel());
await inside('(d.querySelector("#wb-tr").click(),1)');
ok("View conversation shows what was said, without Aide's own instructions", await until(async () => /title bigger/.test(await inside('d.querySelector("#wb-trbody")?.innerText??""')), 9000) && !/first-job|PAGE:|Nothing yet/.test(await inside('d.querySelector("#wb-trbody").innerText')), await inside('d.querySelector("#wb-trbody")?.innerText??""'));
ok("Finish is pressed with the panel open", await clickIn("That's all") && await until(async () => (await job())?.phase === "done", 9000));
await inside('(w.wbSide((w.WB||{}).open||[...d.querySelectorAll("#v-work .wc")].map(e=>e.dataset.wid)[0]),1)').catch(() => 0);
// the bar is redrawn after the job says done: wait for that, then for the button
await until(async () => !!(await inside('d.querySelector("#first-bar")?.dataset.phase?.endsWith("/done")')), 20000);
ok("Finish on the bar can be pressed", await clickIn("Finish"), await inside('(()=>{const b=[...d.querySelectorAll("button")].filter(b=>b.textContent.trim()==="Finish"),n=e=>e?e.tagName+"#"+e.id+"."+e.className:"none";return b.map(b=>{const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,f=document.querySelector("#frame").getBoundingClientRect();return [Math.round(x),Math.round(y),n(d.elementFromPoint(x,y)),n(document.elementFromPoint(f.left+x,f.top+y))].join(" ")}).join(" | ")||"no Finish"})()'));
ok("... and closes it: Command Center is not covered", await until(async () => (await panel()) === "" && (await inside('d.querySelector("#v-work").classList.contains("on")')), 9000), await panel());
const board = () => js("(()=>{const w=document.querySelector('#frame').contentWindow;return w.location.pathname+w.location.search+w.location.hash+' '+[...w.document.querySelectorAll('.view.on')].map(e=>e.id)+' '+(w.document.querySelector('.view.on')?.innerText??'')})()") as Promise<string>;
ok("the end is the work board, with the user's finished jobs counted", await until(async () => { const b = await board(); return b.startsWith("/?all#svc=cc/work v-work") && /done today/.test(b); }, 10000), await board());
ok("Command Center opened with no place in its address is the work board too", await js("fetch('/?all').then(r=>r.text()).then(t=>/const SVC = \\{ list: \\[\\], cur: \"cc\"/.test(t))"));

await post("/act", { reset: 1 });
ok("Command Center answers after a reset with jobs before it", (await overview()) === 200, String(await overview()));
ok("no error on the shell page", !errors.length, errors.join("; "));
preview.kill("SIGTERM"); browser.kill();

// ---------- two writers of first-run.json
const AIDE = join(root, "aide-home");
mkdirSync(join(AIDE, "me"), { recursive: true });
process.env.AIDE_HOME = AIDE;
const C = await import("../src/first-run-card.ts");
const file = C.stateFile(), lock = file + ".lock";
const read = () => JSON.parse(readFileSync(file, "utf8"));
writeFileSync(file, JSON.stringify({ step: "yours", view: "ready", started_at: "x" }));
writeFileSync(lock, "");
spawn("/bin/sh", ["-c", `sleep 0.6; rm "${lock}"`], { stdio: "ignore" });
let t0 = Date.now();
ok("Aide waits while the page is writing", C.move("yours/ready", "yours/t1") && Date.now() - t0 >= 500 && read().view === "t1", `${Date.now() - t0} ms`);
writeFileSync(lock, "");
const page = spawn("python3", ["-c", "from pathlib import Path; import sys; from cc import firstrun; firstrun._move(Path(sys.argv[1]), 'yours', 't2')", AIDE], { cwd: join(REPO, "command-center"), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, stdio: "ignore" });
const left = new Promise((r) => page.on("exit", r));
await sleep(700);
const held = read().view;
rmSync(lock, { force: true });
await left;
ok("the page waits while Aide is writing", held === "t1" && read().view === "t2", `${held} then ${read().view}`);
writeFileSync(lock, ""); utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
t0 = Date.now();
ok("a lock left by a dead process is taken over", C.move("yours/t2", "yours/t3") && Date.now() - t0 < 500 && !existsSync(lock));

rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
