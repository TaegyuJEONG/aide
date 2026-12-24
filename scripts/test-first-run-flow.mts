// The first run's eight steps, page and state (command-center/cc/welcome.html, cc/firstrun.py, cc/firstrun-steps.json, with
// src/first-run-card.ts and src/first-run-talk.ts), on a throwaway home with a real Command Center server on port 8962
// (VS_TEST_PORT) and a real Chrome that shows no window (port 9462, VS_TEST_CHROME_PORT):
//   - the state: the eight steps and their places in order, only forwards, the ids of earlier first runs, the two sides agree
//   - no screenshot is taken before Screen Recording is reported on (a stand-in `open` records every call)
//   - the page, walked from the black opening to the user's own board: what it shows, asks of the Mac and moves by itself at
//     every place; Aide's own part (src/first-run-talk.ts watch) runs too, and the user's words are played with first-run-card
//     move(). System Settings never really opens: `open` is the stand-in.
//   - the ways out: a refused microphone, a switch that belongs to an older copy of Aide, words that do not fit, a page
//     loaded again in the middle, a home with no project
// What Aide makes of the user's words is in scripts/test-first-run-talk.mts. The look is checked by eye.
//   npx tsx scripts/test-first-run-flow.mts
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let failed = 0;
const ok = (name: string, cond: boolean, more = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${more && !cond ? ` (${more})` : ""}`); if (!cond) failed++; };
const REAL_HOME = process.env.HOME; // for the hidden browser only
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.VS_TEST_PORT ?? 8962);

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

type Table = { id: string; say: string; views?: Record<string, string> }[];
const TABLE: Table = JSON.parse(readFileSync(join(REPO, "command-center/cc/firstrun-steps.json"), "utf8")).steps;
const PLACES = TABLE.flatMap((w) => ["", ...Object.keys(w.views ?? {})].map((v) => `${w.id}/${v}`));
const me = (f: string) => join(AIDE, "me", f);
const at = async () => { const v = await get("/api/firstrun"); return `${v.step}/${v.view}`; };
const put = (o: object) => writeFileSync(card.stateFile(), JSON.stringify(o));

// ---- the state
let v = await get("/api/firstrun");
ok("fresh home: the welcome is on, at the first place", v.active && v.step === "voice" && v.view === "" && !v.opened, JSON.stringify([v.step, v.view]));
ok("the table holds the eight steps in order", JSON.stringify(v.steps.map((x: any) => x.id)) === JSON.stringify(["voice", "name", "see", "project", "apply", "change", "build", "yours"]));
ok("Aide's side finds the same place and line", card.step()?.step === "voice" && card.line() === TABLE[0].say);
let agree = true, walked = "";
for (const p of PLACES.slice(1)) {
  const [step, view] = p.split("/");
  const r = view ? await post("/api/firstrun", { view }) : await post("/api/firstrun", { step });
  const w = TABLE.find((x) => x.id === step)!;
  if (`${r.step}/${r.view}` !== p) { walked = p; break; }
  const own = card.line();
  if (own !== ((view ? w.views![view] : w.say).replace(/ ?\[your name\]/g, "")) && p !== "yours/folders") { agree = false; walked = `${p}: ${own}`; }
}
ok("every place can be reached in order, and Aide's line there is the table's", agree && !walked, walked);
await post("/api/firstrun", { view: "t1" }); await post("/api/firstrun", { step: "voice" }); await post("/api/firstrun", { view: "mic" });
ok("nobody moves it backwards", (await at()) === "yours/go", await at());
const bad = await fetch(BASE + "/api/firstrun", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"view":"nowhere"}' });
ok("a place that does not exist is refused", bad.status === 400);
v = await post("/api/firstrun", { step: "done" });
ok("done ends the welcome", v.active === false && card.step() === null);

const OLD: Record<string, string> = { welcome: "voice", projects: "voice", ask: "see", key: "see", fundraising: "project", answers: "project", fill: "project", coach: "project", dash: "project", roles: "project", review: "project", tour: "project" };
for (const [id, to] of Object.entries(OLD)) { put({ step: id, view: "shortlist" }); const a = await at(); ok(`an old home at "${id}" is at ${to} (page and Aide agree)`, a === `${to}/` && card.keyOf(card.step()!) === `${to}/`, a); }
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
const CPORT = Number(process.env.VS_TEST_CHROME_PORT ?? 9462), CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = spawn(CHROME, ["--headless=new", "--use-mock-keychain", "--no-first-run", "--no-default-browser-check", "--disable-extensions", `--user-data-dir=${join(root, "chrome")}`, `--remote-debugging-port=${CPORT}`, "about:blank"],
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
const opens = () => existsSync(OPEN_LOG) ? readFileSync(OPEN_LOG, "utf8") : "";
/** A page at a place, as the user would find it there. */
async function open(state: object, permissions: object, url = "/welcome") {
  await cdp("Page.navigate", { url: "about:blank" }); await sleep(200);
  for (const f of ["permissions-ask.json", "first-run-key.json", "first-run-talk.json"]) rmSync(me(f), { force: true });
  rmSync(OPEN_LOG, { force: true }); put(state); mac(permissions);
  await cdp("Page.navigate", { url: BASE + url }); await until(async () => !!(await js("window.__firstrun&&__firstrun.at")));
  await sleep(300);
}

process.env.VS_FIRST_RUN_PACE = "0.05"; // Aide's pauses after its lines; the page keeps its own time
await open({ step: "voice" }, {}, "/");
let quietAt = 0; // a line sounds for two seconds here
const spoken: string[] = [], stopWatch = T.watch((l: string) => { spoken.push(l); quietAt = Date.now() + 2000; }, 60, { speaking: () => Date.now() < quietAt, hush: () => { quietAt = 0; } });
ok("step 1 opens black, with the hint and the keyboard, and Aide is silent", !(await lit()) && /Hold the right Command key/.test(await text()) && /right Command/.test(await text()) && !spoken.length);
await sleep(2500); ok("the Mac is not asked while the screen is black", !askedOf());
await key("keyDown", "F18"); await sleep(400);
ok("while the talk key is held the ring listens", (await js("document.querySelector('#ring').dataset.m")) === "listening" && !(await lit()));
await key("keyUp", "F18"); await sleep(300);
ok("letting go turns the screen white, with the welcome line", (await lit()) && (await text()).includes(says("voice")));
ok("and Aide says it", await until(() => spoken[0] === says("voice"), 4000), JSON.stringify(spoken));
await pageAt("voice/mic"); const early = askedOf();
ok("the reason comes first, then the Mac asks for the microphone", early === "" && (await text()).includes(says("voice", "mic")) && await until(() => askedOf() === "microphone", 9000), early);
mac({ microphone: "authorized" });
ok("allowed: the second reason, then speech recognition", await pageAt("voice/speech") && askedOf() !== "speech" && (await text()).includes(says("voice", "speech")) && await until(() => askedOf() === "speech", 9000));
mac(HEARS);
ok("both answered: step 2, a dark desktop with nothing on it", await pageAt("name/") && (await text()).trim() === "" && !(await js("document.body.classList.contains('solo')")), JSON.stringify(await text()));
card.move("name/", "name/hi", { name: "Sam" });
ok("Aide greets by name and goes on to step 3", await pageAt("see/", 9000) && spoken.some((l) => l.startsWith("Hi Sam,")), JSON.stringify(spoken));
ok("Settings is not opened before Aide has said why", !opens());
ok("then it opens by itself, at Accessibility", await pageAt("see/ax", 20000) && await until(() => /Privacy_Accessibility/.test(opens()), 5000) && askedOf() === "accessibility" && !/ScreenCapture/.test(opens()));
mac({ ...HEARS, accessibility: true });
ok("switched on: it goes to Screen Recording by itself", await pageAt("see/scr", 9000) && await until(() => /Privacy_ScreenCapture/.test(opens()), 5000) && askedOf() === "screen");
mac({ ...HEARS, accessibility: true, screen: true });
ok("allowed: back at the page, with the fish", await pageAt("see/fish", 15000) && /What do you see\?/.test(await text()) && /Step 3 of 8/.test(await text()) && !(await helpText()) && (await js("(()=>{const c=document.querySelector('#fishc'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let k=0;for(let i=0;i<d.length;i+=4)if(d[i]<60)k++;return k})()")) > 3000);
// Aide's picture is taken at the press, just when the screen blinks: hold the blink at its whitest and look at real pixels
await js("(()=>{const f=document.querySelector('#flash');f.style.animation='none';f.style.opacity='.95'})()");
const shot = (await cdp("Page.captureScreenshot", { format: "png" })).result.data;
const dark = await js(`(async()=>{const i=new Image();i.src="data:image/png;base64,${shot}";await i.decode();const c=document.createElement("canvas");c.width=i.width;c.height=i.height;const g=c.getContext("2d");g.drawImage(i,0,0);const r=document.querySelector("#fishc").getBoundingClientRect(),d=g.getImageData(r.x,r.y,r.width,r.height).data;let k=0;for(let p=0;p<d.length;p+=4)if(d[p]<60)k++;return k})()`);
ok("the blink at the key press never covers the fish", dark > 1500, String(dark));
await js("(()=>{const f=document.querySelector('#flash');f.style.animation=f.style.opacity=''})()");
await until(() => spoken.includes(says("see", "fish")), 9000); // the user answers after the question
card.move("see/fish", "see/sodo");
ok("step 4 opens Program Apply inside the page", await pageAt("project/", 9000) && await until(async () => /Y Combinator/.test(await frameText("#f-cc")), 9000), await frameText("#f-cc"));
ok("Aide turns to its memory", await pageAt("project/memory") && await until(async () => /Kilnbook/.test(await frameText("#f-cc")), 5000));
ok("and to its skills", await pageAt("project/skills") && await until(async () => /Let's apply this/.test(await frameText("#f-cc")), 5000));
ok("step 5 shows the example application, empty", await pageAt("apply/") && await until(async () => /example/i.test(await frameText("#f-form")), 9000) && !/kilnbook\.example/.test(await frameText("#f-form")));
card.move("apply/", "apply/fill");
ok("Let's apply this: it is filled in, and the page says when that is done", await pageAt("apply/fill") && await until(async () => /kilnbook\.example/.test(await frameText("#f-form")), 9000) && await until(() => spoken.includes(says("apply", "filled")), 25000));
ok("step 6 shows the answer with the long dash", await pageAt("change/") && await until(async () => /\u2014/.test(await frameText("#f-form")), 9000));
card.move("change/", "change/two");
const cards = async () => ((await get("/api/work-board")).cards as any[]).filter((c) => /^demo-/.test(c.id)).map((c) => `${c.role ?? ""}:${c.lane}`.toLowerCase()).sort().join(" ");
ok("the request puts two example cards on the board", await until(async () => /Find the AI signals/.test(await frameText("#f-cc")) && /Design how they are marked/.test(await frameText("#f-cc")), 20000));
ok("step 7: the Designer's question is on the board", await pageAt("build/ask") && await until(async () => /How should I mark an AI signal/.test(await frameText("#f-cc")), 9000), await cards());
card.move("build/ask", "build/chose", { mark: "underline" });
ok("after the answer both wait for a look", await pageAt("yours/") && await until(async () => (await cards()).split(" ").every((c) => c.endsWith(":mine")) && /Tour/.test(await frameText("#f-cc")), 9000), await cards());
ok("step 8: Tour on the board starts the review", await js(`(()=>{const b=[...document.querySelector("#f-cc").contentDocument.querySelectorAll("button")].find(x=>x.textContent.trim()==="Tour");b?.click();return !!b})()`));
ok("the tour goes on by itself up to the user's turn", await pageAt("yours/t1", 9000) && await pageAt("yours/t2") && await pageAt("yours/t3"));
await sleep(3500); ok("there it waits for a click", (await at()) === "yours/t3");
await js("location.reload()"); await sleep(1500);
ok("a page loaded again in the middle comes back to the same stop", await pageAt("yours/t3") && await until(async () => (await js("__firstrun.stop")) === 3, 9000), String(await js("__firstrun.stop")));
await press("[data-fix]", "#f-form");
ok("Fix on one: the last stop", await pageAt("yours/t4", 9000));
await press("[data-fixall='make']", "#f-form");
ok("Fix all: done", await pageAt("yours/gone", 9000));
ok("then the user's own projects, a real list", await pageAt("yours/folders") && /Which projects may Aide see\?/.test(await text()) && /recipe-app/.test(await text()) && /~\/Documents\/tax · 1 chat · today/.test(await text()) && /asks once before Aide opens it/.test(await text()), await text());
ok("the example cards are gone from the board", await until(async () => (await cards()) === "", 9000));
await press(".sw[aria-label='tax']");
ok("a switch is real: off is written down for Aide", await until(() => { try { return JSON.parse(readFileSync(me("claude-projects.json"), "utf8")).projects.some((p: any) => p.name === "tax" && p.on === false); } catch { return false; } }, 5000));
// their first request is running: the page ends on their own board, on that project
mkdirSync(join(AIDE, "projects", "recipe"), { recursive: true });
writeFileSync(join(AIDE, "projects", "recipe", "project.json"), JSON.stringify({ name: "Recipe app", name_en: "Recipe app", roles: ["Coder"], repos: [] }));
const log = join(root, "own.jsonl"); writeFileSync(log, JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { content: "Add sign in" } }) + "\n");
writeFileSync(join(AIDE, "tasks.jsonl"), JSON.stringify({ id: "own-1", at: new Date().toISOString(), status: "running", summary: "", pack: "recipe", role: "Coder", model: "Opus", goal: "Add sign in with Google", words: "Let people sign in", cwd: join(HOME, "recipe-app"), session_file: log }) + "\n");
card.move("yours/folders", "yours/go", { say: "I put a Coder on it." });
ok("the first request: the page shows it on their own board", await pageAt("yours/go", 9000) && await until(async () => /Add sign in with Google/.test(await frameText("#f-cc")), 12000), await frameText("#f-cc"));
ok("and the welcome ends there, in Command Center", await until(async () => (await js("location.pathname+location.hash")) === "/#svc=cc/work", 20000) && (await get("/api/firstrun")).active === false, String(await js("location.href")));
ok("Aide said the line of every place once", PLACES.filter((p) => !["voice/micno", "yours/go"].includes(p)).every((p) => { const [a, b] = p.split("/"), l = says(a, b).replace(" [your name]", " Sam"); return spoken.filter((x) => x === l).length === 1; }), JSON.stringify(spoken));
stopWatch();

// ---- the ways out
await open({ step: "voice" }, {});
await press("#open"); ok("a click opens too, and Aide hears of it", await until(lit, 3000) && await until(() => card.opened(), 3000));
await pageAt("voice/mic"); mac({ microphone: "denied" });
ok("a refused microphone is fine: one line, then on", await pageAt("voice/micno", 9000) && (await text()).includes(says("voice", "micno")) && await pageAt("name/", 20000));
await open({ step: "voice" }, {});
writeFileSync(me("first-run-key.json"), JSON.stringify({ held: true, at: new Date(Date.now() + 1000).toISOString() })); await sleep(900);
const heldBlack = !(await lit()); writeFileSync(me("first-run-key.json"), JSON.stringify({ held: false, at: new Date(Date.now() + 2000).toISOString() }));
ok("a press only the Mac app saw opens it, at the release", heldBlack && await until(lit, 3000));
await open({ step: "voice", opened_at: "2026-01-01T00:00:00Z" }, HEARS);
ok("everything allowed already: straight to the name", await pageAt("name/", 20000) && !askedOf());
await open({ step: "name", missed: 1 }, HEARS);
ok("words that did not fit: Skip for now is there, and works", /Skip for now/.test(await helpText()) && await press("[data-skip]") && await pageAt("see/", 5000), await helpText());

// today's failure: the switch looks on, but the Mac says no because it belongs to an older copy of Aide
await open({ step: "see", view: "scr", screen_at: "2026-01-01T00:00:00Z" }, { ...HEARS, accessibility: true, screen_refused: true });
const stuck = await helpText();
ok("a switch of an older copy: one line says what to do", /older copy of Aide/.test(stuck) && /minus button/.test(stuck) && /Ask again/.test(stuck) && /Skip for now/.test(stuck), stuck);
rmSync(me("permissions-ask.json"), { force: true }); rmSync(OPEN_LOG, { force: true });
await press("[data-again]"); ok("Ask again asks the Mac and opens the right page", await until(() => askedOf() === "screen" && /Privacy_ScreenCapture/.test(opens()), 5000));
mac({ ...HEARS, accessibility: true, screen: true }); ok("allowed now: the page goes on by itself", await pageAt("see/fish", 15000) && !(await helpText()));
await open({ step: "see", view: "fish", screen_at: "2026-01-01T00:00:00Z", back_at: "2026-01-01T00:01:00Z" }, { ...HEARS, accessibility: true });
ok("back from a restart and still no: the same line, not a dead end", /minus button/.test(await helpText()) && /Ask again/.test(await helpText()), await helpText());
await press("[data-skip]"); ok("and it can be skipped", await pageAt("project/", 5000));
await open({ step: "see", view: "ax" }, { ...HEARS, accessibility_refused: true });
ok("the same for Accessibility", /older copy of Aide/.test(await helpText()));
await open({ step: "see", view: "scr" }, { ...HEARS, accessibility: true });
ok("nothing for a while: the page helps, and can restart Aide", !(await helpText()) && await until(async () => /Restart Aide/.test(await helpText()), 24000));
await press("[data-restart]"); ok("a failed restart says so", await until(async () => /couldn't restart/.test(await helpText()), 9000), await helpText());

rmSync(join(HOME, ".claude"), { recursive: true, force: true });
await open({ step: "yours", view: "folders" }, HEARS);
ok("a home with no Claude Code project: no empty list, and what to say instead", /hasn't worked in any folder/.test(await text()) && /what you want to build/.test(await text()), await text());
ok("no error on any page", !errors.length, errors.join(" | "));

stop(); browser.kill();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
