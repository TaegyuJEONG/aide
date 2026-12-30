// The first run's nine steps, page and state (command-center/cc/welcome.html, cc/firstrun.py, cc/firstrun-steps.json, with
// src/first-run-card.ts and src/first-run-talk.ts), on a throwaway home with a real Command Center server on a free port
// (VS_TEST_PORT) and a real Chrome that shows no window (VS_TEST_CHROME_PORT):
//   - the state: the nine steps and their places in order, only forwards (the last step's picks may be gone back to), the ids of
//     earlier first runs, the two sides agree, what the last page presses is kept for Aide
//   - no screenshot is taken before Screen Recording is reported on (a stand-in `open` records every call)
//   - the page, walked from the black opening to the user's own board: what it shows, asks of the Mac and moves by itself at
//     every place; Aide's own part (src/first-run-talk.ts watch) runs too, and the user's words are played with first-run-card
//     move(). System Settings never really opens: `open` is the stand-in.
//   - the ways out: a refused microphone, a switch that belongs to an older copy of Aide, words that do not fit, a page
//     loaded again in the middle
// The three starts themselves are in scripts/test-first-job.mts.
// What Aide makes of the user's words is in scripts/test-first-run-talk.mts. The look is checked by eye.
//   npx tsx scripts/test-first-run-flow.mts
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
const freePort = () => new Promise<number>((d) => { const x = createServer(); x.listen(0, "127.0.0.1", () => { const q = (x.address() as any).port; x.close(() => d(q)); }); });

let failed = 0;
const ok = (name: string, cond: boolean, more = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${more && !cond ? ` (${more})` : ""}`); if (!cond) failed++; };
const REAL_HOME = process.env.HOME; // for the hidden browser only
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.VS_TEST_PORT ?? await freePort());

const root = mkdtempSync(join(tmpdir(), "first-run-flow-"));
const HOME = join(root, "home");
const AIDE = join(HOME, "aide-home");
mkdirSync(join(AIDE, "me"), { recursive: true });
process.env.HOME = HOME;
process.env.AIDE_HOME = AIDE;
const fakeBin = join(root, "bin");
mkdirSync(fakeBin);
const OPEN_LOG = join(root, "open-calls.log");
writeFileSync(join(fakeBin, "open"), `#!/bin/sh\necho "$@" >> ${OPEN_LOG}\nexit 0\n`); // stands in for the call that starts the helper's screen capture
chmodSync(join(fakeBin, "open"), 0o755);
process.env.PATH = `${fakeBin}:${process.env.PATH}`;
const openCalls = () => existsSync(OPEN_LOG) ? readFileSync(OPEN_LOG, "utf8").trim().split("\n").filter(Boolean).length : 0;
const standIn = join(root, "claude");
writeFileSync(standIn, `#!/bin/sh\necho '{"type":"result","is_error":false,"result":"ok","session_id":"s"}'\n`);
chmodSync(standIn, 0o755);
process.env.VS_CLAUDE = standIn;
process.env.VS_GH = "/usr/bin/false"; // never the real gh

// ---- the real Command Center server, on its own port and its own data
const server = spawn("python3", ["-m", "cc.server", "--port", String(PORT)], {
  cwd: join(REPO, "command-center"),
  env: { ...process.env, CC_DATA: join(root, "cc-data"), CC_NO_REFRESH: "1", AIDE_URL: "http://127.0.0.1:9" },
  stdio: "ignore",
});
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
const BASE = `http://127.0.0.1:${PORT}`;
const get = async (p: string) => (await fetch(BASE + p)).json() as Promise<any>;
const post = async (p: string, body: unknown) => (await fetch(BASE + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
for (let i = 0; i < 100; i++) { try { await fetch(BASE + "/api/firstrun"); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const card = await import("../src/first-run-card.ts");
const T = await import("../src/first-run-talk.ts");
const screen = await import("../src/screen.ts");
const { getSpeed } = await import("../src/voice.ts");

type Table = { id: string; say: string; views?: Record<string, string>; noname?: Record<string, string> }[];
const TABLE: Table = JSON.parse(readFileSync(join(REPO, "command-center/cc/firstrun-steps.json"), "utf8")).steps;
// a step with no line of its own (yours, start) begins at its first view
const VIEWS: Record<string, string[]> = JSON.parse(String(spawnSync("python3", ["-c", "import json; from cc import firstrun; print(json.dumps(firstrun.VIEWS))"], { cwd: join(REPO, "command-center"), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8" }).stdout));
const PLACES = TABLE.flatMap((w) => [...(w.say ? [""] : []), ...(VIEWS[w.id] ?? []).filter((v) => v in (w.views ?? {}))].map((v) => `${w.id}/${v}`));
const COUNT = { total: 12, text: 8, dropdown: 1, yesno: 1, file: 2 };
const me = (f: string) => join(AIDE, "me", f);
const at = async () => { const v = await get("/api/firstrun"); return `${v.step}/${v.view}`; };
const put = (o: object) => writeFileSync(card.stateFile(), JSON.stringify(o));

// ---- the state
let v = await get("/api/firstrun");
ok("fresh home: the welcome is on, at the first place", v.active && v.step === "voice" && v.view === "" && !v.opened, JSON.stringify([v.step, v.view]));
ok("the table holds the nine steps in order", JSON.stringify(v.steps.map((x: any) => x.id)) === JSON.stringify(["voice", "name", "see", "project", "apply", "change", "build", "yours", "start"]));
ok("Aide's side finds the same place and line", card.step()?.step === "voice" && card.line() === TABLE[0].say);
let agree = true, walked = "";
for (const p of PLACES.slice(1)) {
  const [step, view] = p.split("/");
  const r = await post("/api/firstrun", { step, ...(view ? { view } : {}) });
  const w = TABLE.find((x) => x.id === step)!;
  if (`${r.step}/${r.view}` !== p) { walked = p; break; }
  const own = card.line();
  if (own !== ((view ? w.noname?.[view] ?? w.views![view] : w.say).replace(/ ?\[your name\]/g, "").replace("[asks]", card.asksLine()))) { agree = false; walked = `${p}: ${own}`; }
}
ok("every place can be reached in order, and Aide's line there is the table's", agree && !walked, walked);
await post("/api/firstrun", { view: "t1" }); await post("/api/firstrun", { step: "voice" }); await post("/api/firstrun", { view: "mic" });
ok("nobody moves it backwards", (await at()) === "start/end", await at());
await post("/api/firstrun", { view: "pick" });
ok("inside the last step the picks may be gone back to", (await at()) === "start/pick" && card.keyOf(card.step()!) === "start/pick", await at());
const acts = () => existsSync(me("first-job-act.jsonl")) ? readFileSync(me("first-job-act.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
await post("/api/firstrun", { job: { do: "start", kind: "fix" } }); await post("/api/firstrun", { job: { do: "say", text: "Search can't find it." } });
ok("what the last page presses is one line each for Aide, with the time", acts().map((a) => `${a.do} ${a.kind ?? a.text}`).join("|") === "start fix|say Search can't find it." && acts().every((a) => !!a.at), JSON.stringify(acts()));
const badAct = await fetch(BASE + "/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"job":{"do":"rm"}}' });
ok("an act that does not exist is refused and not kept", badAct.status === 400 && acts().length === 2);
ok("no job yet: the page gets none", (await get("/api/firstrun")).job === null);
writeFileSync(me("first-job.json"), JSON.stringify({ id: "j", kind: "fix", phase: "words", say: "What's wrong?" }));
ok("the page reads Aide's job as Aide wrote it", (await get("/api/firstrun")).job?.phase === "words");
rmSync(me("first-job.json")); rmSync(me("first-job-act.jsonl"));
const bad = await fetch(BASE + "/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"view":"nowhere"}' });
ok("a place that does not exist is refused", bad.status === 400);
v = await post("/api/firstrun", { step: "done" });
ok("done ends the welcome", v.active === false && card.step() === null);

const OLD: Record<string, string> = { welcome: "voice", projects: "voice", ask: "see", key: "see", fundraising: "project", answers: "project", fill: "project", coach: "project", dash: "project", roles: "project", review: "project", tour: "project" };
for (const [id, to] of Object.entries(OLD)) { put({ step: id, view: "shortlist" }); const a = await at(); ok(`an old home at "${id}" is at ${to} (page and Aide agree)`, a === `${to}/` && card.keyOf(card.step()!) === `${to}/`, a); }
for (const [step, view, to] of [["yours", "folders", "start/pick"], ["yours", "go", "start/pick"], ["yours", "", "yours/ready"], ["yours", "why2", "yours/ready"], ["yours", "t0", "yours/ready"], ["guide", "now", "project/"], ["start", "", "start/pick"]]) {
  put({ step, view: view || undefined }); const a = await at(); ok(`an old home at "${step}/${view}" is at ${to} (page and Aide agree)`, a === to && card.keyOf(card.step()!) === to, a);
}
// what the page tells Aide about its own screen
put({ step: "build", view: "ask" });
await post("/api/firstrun", { shown: "build/ask" }); await post("/api/firstrun", { asks: COUNT }); await post("/api/firstrun", { fill: { n: 3, total: 12, label: "Company URL" } });
ok("the page's own notes reach Aide: the screen that stands, the form's count, how far it is filled", card.page().shown === "build/ask" && JSON.stringify(card.page().asks) === JSON.stringify(COUNT) && card.page().fill?.n === 3 && card.lookOf("apply/fill")?.title === "Filling the form, 3 of 12", JSON.stringify(card.page()));
rmSync(card.pageFile(), { force: true });
put({ step: "yours", view: "t2", mark: "color" }); v = await get("/api/firstrun");
ok("with color chosen the page is told so, and the tour's second line says colored", v.mark === "color" && v.say === card.COLORED && card.line() === card.COLORED, JSON.stringify([v.mark, v.say]));
put({ step: "name", name: "Sam" }); ok("the name is handed to the page", (await get("/api/firstrun")).name === "Sam");
put({ step: "name", missed: 1, say: "x", say_for: "name/" }); v = await get("/api/firstrun");
ok("what Aide keeps with a place reaches the page", v.missed === true && v.say === "x");
v = await post("/api/firstrun", { step: "see" }); ok("and is gone at the next place", !v.missed && !v.say && !JSON.parse(readFileSync(card.stateFile(), "utf8")).say_for);
for (const what of ["microphone", "speech", "accessibility", "screen"]) ok(`the page can have the Mac app ask for ${what}`, (await post("/api/firstrun/ask", { ask: what })).ok === true && JSON.parse(readFileSync(me("permissions-ask.json"), "utf8")).ask === what);

rmSync(card.stateFile(), { force: true });
mkdirSync(join(AIDE, "projects", "fundraising"), { recursive: true });
writeFileSync(join(AIDE, "projects", "fundraising", "project.json"), "{}");
ok("a home with only the built-in example is still a first run (page and Aide agree)", (await at()) === "voice/" && card.step()?.step === "voice");
rmSync(card.stateFile(), { force: true });
mkdirSync(join(AIDE, "projects", "mine"), { recursive: true });
writeFileSync(join(AIDE, "projects", "mine", "project.json"), "{}");
ok("a home with the user's own project is not a first run", card.step() === null && (await get("/api/firstrun")).active === false);
rmSync(join(AIDE, "projects"), { recursive: true, force: true });
ok("the installer starts a new home at the voice step", /"step":"voice"/.test(readFileSync(join(REPO, "install/install.sh"), "utf8")));

// ---- no screenshot before Screen Recording is on
const perms = (screen_: boolean) => writeFileSync(join(AIDE, "me", "permissions.json"), JSON.stringify({ accessibility: true, screen: screen_, microphone: "authorized", speech: "authorized" }));
writeFileSync(card.stateFile(), JSON.stringify({ step: "see", view: "fish" }));
perms(false);
const n0 = openCalls();
const r1: any = await screen.captureScreen(800).then(() => "took", (e: Error) => e.message);
ok("first run, Screen Recording off: no screenshot, and the reason is the usual one", r1 !== "took" && /Screen Recording is off/.test(r1) && openCalls() === n0, r1);
rmPerms();
function rmPerms() { try { writeFileSync(join(AIDE, "me", "permissions.json"), "not json"); } catch {} }
const r1b: any = await screen.captureScreen(800).then(() => "took", (e: Error) => e.message);
ok("first run, the helper has not reported yet: no screenshot either", r1b !== "took" && openCalls() === n0, r1b);
perms(true);
const r2 = await screen.captureScreen(800).then(() => "took", () => "tried");
ok("first run, Screen Recording reported on: the helper is asked to take it", openCalls() === n0 + 1, r2);
perms(false);
writeFileSync(card.stateFile(), JSON.stringify({ step: "done" }));
const n1 = openCalls();
await screen.captureScreen(800).catch(() => {});
ok("after the first run the helper's own check decides (the call goes through)", openCalls() === n1 + 1);

// ---- voice speed default
ok("the shipped voice speed is 1x", JSON.parse(readFileSync(join(REPO, "config/voice.json"), "utf8")).speed === 1);
ok("Aide's default speed with no saved choice is 1x", getSpeed() === 1, String(getSpeed()));

// ---- the page's text
const html = await (await fetch(BASE + "/welcome")).text();
ok("/welcome and the ring's script are served, with no Korean", /__firstrun/.test(html) && !/[가-힣]/.test(html + await (await fetch(BASE + "/welcome-ring.js")).text()));
ok("no Next or Continue button", !/>(Next|Continue)</.test(html));

// ---- the page itself, in a real browser with no window
const seeded = spawnSync("python3", ["-m", "cc.fundraising", "seed", "--home", AIDE, "--data", join(root, "cc-data")], { cwd: join(REPO, "command-center"), encoding: "utf8" });
ok("the example project is there, as the installer puts it", seeded.status === 0, seeded.stderr);
for (const [dir, slug] of [["recipe-app", "-recipe-app"], ["Documents/tax", "-Documents-tax"]]) {
  mkdirSync(join(HOME, dir), { recursive: true }); mkdirSync(join(HOME, ".claude", "projects", slug), { recursive: true });
  writeFileSync(join(HOME, ".claude", "projects", slug, "a.jsonl"), JSON.stringify({ cwd: join(HOME, dir) }) + "\n");
}
const CPORT = Number(process.env.VS_TEST_CHROME_PORT ?? await freePort()), CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = spawn(CHROME, ["--headless=new", "--mute-audio", "--use-mock-keychain", "--no-first-run", "--no-default-browser-check", "--disable-extensions", `--user-data-dir=${join(root, "chrome")}`, `--remote-debugging-port=${CPORT}`, "about:blank"],
  { stdio: "ignore", env: { ...process.env, HOME: REAL_HOME } });
process.on("exit", () => { try { browser.kill(); } catch {} });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let target: any;
for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${CPORT}/json`)).json() as any[]).find((x) => x.type === "page"); } catch {} if (!target) await sleep(150); }
if (!target) { ok("a hidden Chrome starts", false); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map<number, (m: any) => void>(), errors: string[] = [];
let n = 0;
ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id) waiting.get(m.id)?.(m); else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
await new Promise((r) => { ws.onopen = r; });
const cdp = (method: string, params: object = {}) => new Promise<any>((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expression: string) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (f: () => Promise<boolean> | boolean, ms = 25000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await f()) return true; return false; };
const key = (type: "keyDown" | "keyUp", code = "MetaRight") => cdp("Input.dispatchKeyEvent", { type, code, key: code === "F18" ? "F18" : "Meta" });
const press = (sel: string, frame = "") => js(`(()=>{const d=${frame ? `document.querySelector("${frame}").contentDocument` : "document"},b=d.querySelector(${JSON.stringify(sel)});if(!b)return false;b.click();return true})()`);
const text = () => js("document.body.innerText") as Promise<string>;
const frameText = (id: string) => js(`document.querySelector("${id}.on")?.contentDocument?.body?.innerText??""`) as Promise<string>;
const helpText = () => js("document.querySelector('#help').hidden?'':document.querySelector('#help').innerText") as Promise<string>;
const lit = () => js("document.body.classList.contains('lit')") as Promise<boolean>;
const pageAt = async (k: string, ms?: number) => { const r = await until(async () => (await js("window.__firstrun&&__firstrun.at")) === k, ms); await sleep(350); return r; };
const says = (id: string, view = "") => { const w = TABLE.find((x) => x.id === id)!; return view ? w.views![view] : w.say; };
await cdp("Page.enable"); await cdp("Runtime.enable"); await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, screenWidth: 1440, screenHeight: 900 });

const mac = (p: object) => writeFileSync(me("permissions.json"), JSON.stringify({ accessibility: false, screen: false, microphone: "notDetermined", speech: "notDetermined", at: new Date().toISOString(), ...p }));
const HEARS = { microphone: "authorized", speech: "authorized" };
const askedOf = () => { try { return JSON.parse(readFileSync(me("permissions-ask.json"), "utf8")).ask as string; } catch { return ""; } };
const askedOpen = () => { try { return JSON.parse(readFileSync(me("permissions-ask.json"), "utf8")).open === true; } catch { return false; } };
const opens = () => existsSync(OPEN_LOG) ? readFileSync(OPEN_LOG, "utf8") : "";
/** A page at a place, as the user would find it there. */
async function open(state: object, permissions: object, url = "/welcome") {
  await cdp("Page.navigate", { url: "about:blank" }); await sleep(200);
  for (const f of ["permissions-ask.json", "first-run-key.json", "first-run-talk.json", "first-run-page.json"]) rmSync(me(f), { force: true });
  rmSync(OPEN_LOG, { force: true }); put(state); mac(permissions);
  await cdp("Page.navigate", { url: BASE + url }); await until(async () => !!(await js("window.__firstrun&&__firstrun.at")));
  await sleep(300);
}

process.env.VS_FIRST_RUN_PACE = "0.05"; // Aide's pauses after its lines; the page keeps its own time
/** The user's own click: a browser lets a page make sounds only after one */
async function click(sel: string) {
  const r = await js(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});if(!b||!b.getClientRects().length)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  if (!r) return false;
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...r, button: "left", clickCount: 1 });
  return true;
}
const fishDrawn = async () => (await js("(()=>{const c=document.querySelector('#fishc');if(!c)return 0;const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let k=0;for(let i=0;i<d.length;i+=4)if(d[i]<60)k++;return k})()")) as number;
const line = (id: string, view = "") => says(id, view).replace(" [your name]", " Sam").replace("[asks]", card.asksLine(COUNT));
const heard = (id: string, view = "", ms = 12000) => until(() => spoken.includes(line(id, view)), ms);
await open({ step: "voice" }, {}, "/");
let quietAt = 0; // a line sounds for two seconds here
const spoken: string[] = [], stopWatch = T.watch((l: string) => { spoken.push(l); quietAt = Date.now() + 2000; }, 60, { speaking: () => Date.now() < quietAt });
await sleep(1500);
const cap = () => js("document.querySelector('#cap').textContent"), first = await cap();
ok("only the ring and its line wait, with nothing said yet", first === "Click anywhere to hear me" && !!(await js("document.querySelector('#about').hidden")) && !spoken.length, JSON.stringify([first, spoken]));
ok("and opens at the first click", await click("#open") && await until(async () => (await cap()) !== first, 9000));
ok("with the welcome line, which Aide says", (await text()).includes(says("voice")) && await until(() => spoken[0] === says("voice"), 6000), JSON.stringify(spoken));
await pageAt("voice/mic"); const early = askedOf();
ok("the reason comes first, then the Mac asks for the microphone", early === "" && (await text()).includes(says("voice", "mic")) && await until(() => askedOf() === "microphone", 9000), early);
mac({ microphone: "authorized" });
ok("allowed: the second reason, then speech recognition", await pageAt("voice/speech") && askedOf() !== "speech" && await until(() => askedOf() === "speech", 9000));
mac(HEARS);
ok("both answered: step 2", await pageAt("name/") && !(await js("document.body.classList.contains('solo')")), JSON.stringify(await text()));
await heard("name");
card.move("name/", "name/hi", { name: "Sam" });
ok("Aide greets by name and goes on to step 3", await pageAt("see/", 12000) && spoken.some((l) => l.startsWith("Hi Sam.")), JSON.stringify(spoken));
ok("then the Mac app is asked for Accessibility, and the page opens nothing over the Mac's box", await pageAt("see/ax", 20000) && await until(() => askedOf() === "accessibility", 12000) && !askedOpen() && !opens());
// the words are on Aide's card, so the page does not repeat them (29 Dec: no centre sentence that repeats the card)
ok("the two switches, nothing to press", /Accessibility/.test(await text()) && /Screen Recording/.test(await text()) && !(await js("document.querySelector('#two button')")));
await heard("see", "ax");
mac({ ...HEARS, accessibility: true });
ok("switched on: it goes to Screen Recording by itself", await pageAt("see/scr", 12000) && await until(() => askedOf() === "screen", 12000) && !askedOpen());
await heard("see", "scr"); // no line is cut: this one waits for the one before
ok("the second switch is asked for alone: nothing yet of Quit and Reopen", !/reopen/i.test(says("see", "scr")) && !spoken.some((l) => /reopen/i.test(l)), JSON.stringify(spoken.slice(-2)));
mac({ ...HEARS, accessibility: true, screen_waits: true }); await sleep(1500);
ok("switched on, the Mac's box not there yet: Aide waits", (await at()) === "see/scr" && !spoken.some((l) => /reopen/i.test(l)));
mac({ ...HEARS, accessibility: true, screen_waits: true, reopen_box: true });
ok("the box is up: now Aide asks for Quit and Reopen, once, out loud", await pageAt("see/reopen", 5000) && await until(() => spoken.filter((l) => /Click Quit and Reopen/i.test(l)).length === 1, 9000), JSON.stringify(spoken.slice(-2)));
await sleep(3000); ok("and the page has no second button beside the Mac's", !(await js("document.querySelector('#two button')")) && (await js("document.querySelectorAll('#two li.on').length")) === 2, await text());
mac({ ...HEARS, accessibility: true, screen: true });
ok("allowed: back at the page, with the fish", await pageAt("see/fish", 20000) && /What do you see\?/.test(await text()) && !/Step \d+ of/.test(await text()) && !(await helpText()) && await until(async () => (await fishDrawn()) > 3000, 6000));
// Aide's picture is taken at the press, just when the screen blinks: hold the blink at its whitest and look at real pixels
await js("(()=>{const f=document.querySelector('#flash');f.style.animation='none';f.style.opacity='.95'})()");
const shot = (await cdp("Page.captureScreenshot", { format: "png" })).result.data;
const dark = await js(`(async()=>{const i=new Image();i.src="data:image/png;base64,${shot}";await i.decode();const c=document.createElement("canvas");c.width=i.width;c.height=i.height;const g=c.getContext("2d");g.drawImage(i,0,0);const r=document.querySelector("#fishc").getBoundingClientRect(),d=g.getImageData(r.x,r.y,r.width,r.height).data;let k=0;for(let p=0;p<d.length;p+=4)if(d[p]<60)k++;return k})()`);
ok("the blink at the key press never covers the fish", dark > 1500, String(dark));
await js("(()=>{const f=document.querySelector('#flash');f.style.animation=f.style.opacity=''})()");
await heard("see", "fish"); // the user answers after the question
card.move("see/fish", "see/sodo");
ok("then closing Aide and bringing it back, on the pictured keyboard, with the words 'right Command' once", await pageAt("see/esc", 20000) && !(await js("document.querySelector('#kbdbox .keytip')")));
await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
ok("Escape typed in the page asks the Mac app to close the card", await until(() => existsSync(me("first-run-esc.json")), 5000));
ok("and the keyboard is still there", await pageAt("see/esc", 20000) && await until(async () => /esc/.test(String(await js("document.querySelector('#kbdbox').innerText"))), 6000), await at());
await heard("see", "esc");
card.move("see/esc", "see/back"); await pageAt("see/back"); card.move("see/back", "see/ready");
const ccShows = async (re: RegExp) => until(async () => re.test(await frameText("#f-cc")), 12000);
ok("step 4: the pages of Command Center, Data sources first", await pageAt("project/sources", 30000) && await ccShows(/Data sources/i), (await frameText("#f-cc")).slice(0, 300));
ok("then the memory, Claude Code's and Aide's own", await pageAt("project/mem", 20000) && await ccShows(/Memory/i) && await pageAt("project/own", 20000), await at());
ok("then the skills", await pageAt("project/kit", 20000) && await ccShows(/Skills/i), (await frameText("#f-cc")).slice(0, 300));
ok("the form opens in Aide's browser and there it waits for the user", await pageAt("apply/go", 30000) && await heard("apply", "go", 20000) && await sleep(1500).then(at) === "apply/go", await at());
card.move("apply/go", "apply/fill");
ok("Let's apply this: the example form is filled in, and the page says when that is done", await pageAt("apply/fill", 20000) && await until(async () => /example/i.test(await frameText("#f-form")) && /kilnbook\.example/.test(await frameText("#f-form")), 20000) && await pageAt("apply/filled", 40000) && await heard("apply", "filled", 20000), await at());
ok("then the memory the answers came from", await pageAt("apply/facts", 30000) && await ccShows(/Kilnbook/) && await ccShows(/Used for/i), (await frameText("#f-cc")).slice(0, 300));
ok("then the Skills page (its example steps are drawn in the preview only)", await pageAt("apply/skill", 30000) && await ccShows(/Skills/), (await frameText("#f-cc")).slice(0, 300));
ok("no project sidebar beside them", !/Startup programs|Application material/.test(await frameText("#f-cc")));
ok("step 6 shows the answer with the long dash", await pageAt("change/", 30000) && await until(async () => /\u2014/.test(await frameText("#f-form")), 9000), await at());
await heard("change", "", 20000);
ok("there it waits for the user's words", await sleep(1500).then(at) === "change/");
card.move("change/", "change/two");
ok("the request: two agents build it, then the Tour waits for the user", await pageAt("yours/ready", 30000) && spoken.includes(line("change", "two")), `${await at()}`);
await heard("yours", "ready", 20000); await sleep(1500);
ok("nothing moves before Tour is pressed", (await at()) === "yours/ready");
card.move("yours/ready", "yours/t1");
ok("Tour: the count, the marks, then Fix all", await pageAt("yours/t4", 40000), await at());
await heard("yours", "t4", 20000); await sleep(1500);
ok("there it waits for a click", (await at()) === "yours/t4");
await until(async () => !!(await js("!!document.querySelector('#f-form').contentDocument.querySelector(\"[data-fixall='make']\")")), 12000);
await press("[data-fixall='make']", "#f-form");
ok("Fix all: done, then the project picker, and never the three starts", await pageAt("yours/gone", 12000) && await pageAt("start/pick", 30000) && await until(async () => !!(await js("!!document.querySelector('#dlg #p-new') && !document.querySelector('#last')")), 9000), `${await at()} ${await text()}`);
const cards = async () => ((await get("/api/work-board")).cards as any[]).filter((c) => /^demo-(applier|coder|designer)/.test(c.id)).map((c) => `${c.role ?? ""}:${c.lane}`.toLowerCase()).sort().join(" ");
ok("no example card is left on the board", await until(async () => (await cards()) === "", 9000), await cards());
await heard("start", "pick", 20000).catch(() => false);
await press("#p-new");
await js("(()=>{const i=document.querySelector('#np-name');i.value='soup shelf';i.dispatchEvent(new Event('input',{bubbles:true}))})()");
await press("#np-create");
ok("a pick pressed on the page is kept for Aide", await until(() => existsSync(me("first-job-act.jsonl")) && /"do": ?"pick".*soup shelf/.test(readFileSync(me("first-job-act.jsonl"), "utf8")), 5000));
// Aide's answer to it (src/first-pick.ts, tried in scripts/test-first-pick.mts): the run is over, on Memory, where the project now is
mkdirSync(join(AIDE, "projects", "soup-shelf"), { recursive: true });
writeFileSync(join(AIDE, "projects", "soup-shelf", "project.json"), JSON.stringify({ name: "soup shelf", repos: [HOME], made_from: "claude-code" }));
card.keep("start/pick", { picked: "soup-shelf" });
card.startView("done");
ok("after the pick the page is Memory in Command Center", await until(async () => (await js("location.pathname+location.hash")) === "/#svc=aide/memory", 20000), String(await js("location.href")));
await cdp("Page.navigate", { url: BASE + "/welcome" });
ok("and the welcome does not come back after a reload", await until(async () => (await js("location.pathname+location.hash")) === "/#svc=aide/memory", 20000) && (await get("/api/firstrun")).active === false, String(await js("location.href")));
const WALKED = ["voice/", "voice/mic", "voice/speech", "name/", "see/", "see/ax", "see/scr", "see/reopen", "see/fish", "see/sodo", "see/esc", "see/ready", "project/", "project/sources", "project/mem", "project/own", "project/kit", "apply/go", "apply/fill", "apply/filled", "apply/facts", "apply/skill", "change/", "change/two", "yours/t4", "yours/gone", "start/pick"];
const saidOf = (p: string) => { const [a, b] = p.split("/"); const l = p === "name/hi" ? "" : line(a, b); return spoken.filter((x) => x === l).length; };
const walkedOff = WALKED.filter((p) => { const [a, b] = p.split("/"); return line(a, b) !== "" && saidOf(p) !== 1; });
ok("Aide said the line of every place once", !walkedOff.length, JSON.stringify(walkedOff.map((p) => [p, saidOf(p)])));
stopWatch();

// ---- places the walk no longer passes through by itself; they are still there, and are opened directly (no Aide running)
const ALL = { ...HEARS, accessibility: true, screen: true };
const drawnNow = () => js(`(()=>{const d=document.querySelector("#f-form").contentDocument,q=[...d.querySelectorAll(".q")],n={total:q.length,text:0,dropdown:0,yesno:0,file:0};for(const e of q){const t=e.querySelector(".in")?.textContent??"";if(/Choose file/.test(t))n.file++;else if(/Choose one/.test(t))n.dropdown++;else if(e.querySelectorAll(".rd").length===2)n.yesno++;else n.text++}return n})()`);
await open({ step: "apply", name: "Sam" }, ALL);
await until(() => !!card.page().asks, 12000);
const drawn = await drawnNow();
ok("the empty form: the page counts what it asks for", !!card.page().asks && !/kilnbook\.example/.test(await frameText("#f-form")));
card.move("apply/", "apply/asks");
ok("the line that says what the form asks for has the numbers that are really on the form", JSON.stringify(card.page().asks) === JSON.stringify(drawn) && !!card.line()?.startsWith(`${drawn.total} things: `), JSON.stringify([card.page().asks, drawn, card.line()]));
await open({ step: "apply", view: "own", name: "Sam" }, ALL);
ok("where Aide works on a real website: its own browser", await pageAt("apply/own", 15000) && await until(async () => /browser/i.test(await frameText("#f-form")), 9000), await at());
await open({ step: "build", name: "Sam" }, ALL);
ok("the request puts two more example cards on the board", await until(async () => /Find the AI signals/.test(await frameText("#f-cc")) && /Design how they are marked/.test(await frameText("#f-cc")), 20000), await cards());
card.move("build/", "build/ask");
ok("the Designer's question is on the board", await pageAt("build/ask") && await until(async () => /How should I mark an AI signal/.test(await frameText("#f-cc")), 12000), await cards());
card.move("build/ask", "build/chose", { mark: "underline" }); await pageAt("build/chose"); card.move("build/chose", "build/half"); await pageAt("build/half"); card.move("build/half", "build/both"); await pageAt("build/both");
ok("after the answer all three wait for a look, two of them with a Tour", await pageAt("build/both", 30000) && await until(async () => (await cards()).split(" ").every((c) => c.endsWith(":mine")) && /Tour/.test(await frameText("#f-cc")), 12000), `${await at()} ${await cards()}`);
ok("Tour on the board starts the review", await js(`(()=>{const b=[...document.querySelector("#f-cc").contentDocument.querySelectorAll("button")].find(x=>x.textContent.trim()==="Tour");b?.click();return !!b})()`));
// with no Aide each stop's line is taken as said after its own length
ok("the tour goes on by itself up to the user's turn", await pageAt("yours/t1", 20000) && await pageAt("yours/t2", 40000) && await pageAt("yours/t4", 40000), await at());
await sleep(3500); ok("there it waits for a click", (await at()) === "yours/t4");
// Aide is back for this part: it says when a line begins, which a page loaded again waits for
let tourQuiet = 0;
const stopTour = T.watch(() => { tourQuiet = Date.now() + 2000; }, 60, { speaking: () => Date.now() < tourQuiet });
await js("location.reload()"); await sleep(1500);
ok("a page loaded again in the middle comes back to the same stop", await pageAt("yours/t4") && await until(async () => (await js("__firstrun.stop")) === 4, 40000), String(await js("__firstrun.stop")));
await press("[data-fixall='make']", "#f-form");
ok("Fix all: done", await pageAt("yours/gone", 12000), await at());
stopTour();
await open({ step: "yours", view: "center", name: "Sam" }, ALL);
await post("/api/demo/board", { phase: "review" });
ok("Command Center with the three finished jobs", await until(async () => (await cards()).split(" ").filter((c) => c.endsWith(":mine")).length === 3, 12000), await cards());
await sleep(2500); ok("there it waits for the user", (await at()) === "yours/center");

// ---- the ways out
await open({ step: "voice" }, {});
ok("opening is heard of by Aide", await click("#open") && await until(lit, 9000) && await until(() => card.opened(), 3000));
await pageAt("voice/mic"); mac({ microphone: "denied" });
ok("a refused microphone is fine: one line, then on", await pageAt("voice/micno", 9000) && (await text()).includes(says("voice", "micno")) && await pageAt("name/", 20000));
await open({ step: "voice", opened_at: "2026-01-01T00:00:00Z" }, HEARS);
ok("everything allowed already: straight to the name", (await click("#open"), await pageAt("name/", 30000)) && !askedOf());
await open({ step: "name", missed: 1 }, HEARS);
ok("words that did not fit: Skip for now is there, and works", /Skip for now/.test(await helpText()) && await press("[data-skip]") && await pageAt("see/", 5000), await helpText());

// today's failure: the switch looks on, but the Mac says no because it belongs to an older copy of Aide
await open({ step: "see", view: "scr", screen_at: "2026-01-01T00:00:00Z" }, { ...HEARS, accessibility: true, screen_refused: true });
const stuck = await helpText();
ok("a switch of an older copy: one line says what to do", /older copy of Aide/.test(stuck) && /minus button/.test(stuck) && /Ask again/.test(stuck) && /Skip for now/.test(stuck), stuck);
rmSync(me("permissions-ask.json"), { force: true }); rmSync(OPEN_LOG, { force: true });
await press("[data-again]"); ok("Ask again asks the Mac, which opens the list at once", await until(() => askedOf() === "screen" && askedOpen(), 5000));
mac({ ...HEARS, accessibility: true, screen: true }); ok("allowed now: the page goes on by itself", await pageAt("see/fish", 15000) && !(await helpText()));
await open({ step: "see", view: "fish", screen_at: "2026-01-01T00:00:00Z", back_at: "2026-01-01T00:01:00Z" }, { ...HEARS, accessibility: true });
ok("no screen permission: the fish is not played, Aide goes on", await pageAt("see/esc", 9000), await at());
await open({ step: "see", view: "ax" }, { ...HEARS, accessibility_refused: true });
ok("the same for Accessibility", /older copy of Aide/.test(await helpText()));
await open({ step: "see", view: "scr" }, { ...HEARS, accessibility: true });
ok("switch off: no quit or restart is offered", !(await js("document.querySelector('#two button, [data-reopen], [data-restart]')")));
mac({ ...HEARS, accessibility: true, screen_waits: true });
ok("switch on but Aide must reopen: the page says so and offers it", await until(async () => /It's on\. One more press\./.test(await text()), 5000) && !!(await js("document.querySelector('[data-reopen]')")));
await press("[data-reopen]"); ok("that button asks the Mac app to quit and reopen", await until(() => askedOf() === "reopen", 5000));
await open({ step: "see", view: "reopen" }, { ...HEARS, accessibility: true, screen_waits: true, reopen_box: true }); await sleep(3000);
ok("the Mac's box is up: no Restart button", !(await js("document.querySelector('[data-reopen]')")));
mac({ ...HEARS, accessibility: true, screen_waits: true });
ok("closed with Later: then the page offers it", await until(async () => !!(await js("document.querySelector('[data-reopen]')")), 7000));
await open({ step: "see", view: "scr" }, { ...HEARS, accessibility: true, reopened: true });
ok("back and still off: the same step again, and it says so", await until(async () => /It is still off\./.test(await text()), 5000) && (await at()) === "see/scr", await at());

ok("no error on any page", !errors.length, errors.join(" | "));

stop(); browser.kill();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
