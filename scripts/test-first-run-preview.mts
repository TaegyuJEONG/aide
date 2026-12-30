// The preview of the first run (scripts/preview/run.mts and shell.html), started as a person starts it and used in a real
// Chrome that shows no window, with mouse events. It runs on free ports (VS_TEST_PORT, VS_TEST_CHROME_PORT).
//   - the walk ends on the project picker, and a pick ends the first run
//   - Command Center still answers after "Replay"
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

// ---------- the last step: the project picker (the same page as in the app; src/first-pick.ts is tried in test-first-pick.mts)
const overview = async () => (await fetch(BASE + "/api/overview").catch(() => null))?.status;
ok("Command Center answers after Replay", (await overview()) === 200, String(await overview()));
await post("/api/firstrun", { step: "start", view: "pick" });
const frame = (code: string) => js(`(()=>{const d=document.querySelector("#frame").contentDocument;return ${code}})()`);
ok("the walk ends on the picker: the sample's projects and New project, no three starts", await until(async () => !!(await frame('!!d.querySelector("#dlg .pj-row")&&!!d.querySelector("#p-new")&&!d.querySelector("#last")')), 20000));
ok("Aide asks which project, and offers no choice buttons", await until(async () => { const v = await state(); return /Which project shall we open\?$/.test(v.line) && !v.buttons.length; }, 20000), JSON.stringify([(await state()).line, (await state()).buttons]));
await frame('(d.querySelector("#dlg .pj-row").click(),1)');
ok("a pick ends the first run on Memory, where the project now is", await until(async () => (await get("/api/firstrun")).active === false, 15000) && await until(async () => /#svc=aide\/memory/.test(String(await js('document.querySelector("#frame").contentWindow.location.hash'))), 15000), String(await js('document.querySelector("#frame").contentWindow.location.href')));
ok("Aide's card then says what to do", await until(async () => (await state()).line === "Describe a task or ask a question.", 9000), (await state()).line);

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
