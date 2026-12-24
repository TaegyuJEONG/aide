// The first run's four-step flow (command-center/cc/welcome.html, cc/firstrun.py, cc/firstrun-steps.json, src/first-run-card.ts,
// src/first-run-talk.ts, src/screen.ts), on a throwaway home with a real Command Center server on port 8962 (VS_TEST_PORT):
//   - one Next walks the four step ids in order, then done; each step's line is the planned English line, on the page's side
//     (the table the page reads) and on Aide's side (the card's line and what Aide says out loud)
//   - step 2: Restart Aide is noted, Aide coming back says "I'm back." and moves the page on by itself; Continue works too
//   - step 3: the right Command key held shows Listening (a file only while that step is on)
//   - a home stopped on a step cut from the 13-step run is at the last step
//   - no screenshot is taken before Screen Recording is reported on (a stand-in `open` records every call)
//   - the voice speed default is 1
//   - the page's own script, run on a stand-in page (no browser): the black opening, the white flip when the talk key is
//     held, the reason before the Mac is asked, steps 1 to 3 moving on by themselves, and every step finishable when a
//     permission is refused or the restart fails. The look itself is checked by eye.
// The older first-run tests (nothing leaves the Mac without a plain yes, stop/cancel) stay in scripts/test-first-run-talk.mts.
//   npx tsx scripts/test-first-run-flow.mts
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let failed = 0;
const ok = (name: string, cond: boolean, more = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${more && !cond ? ` (${more})` : ""}`); if (!cond) failed++; };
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

// The plan's lines (the user's words, exact).
const PLAN: [string, string][] = [
  ["voice", "Hi, I'm Aide. You talk, I do the work. First, I need to hear you."],
  ["see", "Next, let me see your screen, so I can help with what's in front of you."],
  ["key", "Hold the right Command key and talk. Let go to send."],
  ["yours", "You're set. Try me on your own work: hold the right Command key and say what you need."],
];

// ---- a fresh home starts at step 1
let v = await get("/api/firstrun");
ok("fresh home: the welcome is on, at the voice step", v.active && v.step === "voice", JSON.stringify(v.step));
ok("the page's table holds the four steps in order, and nothing else", JSON.stringify(v.steps.map((s: any) => s.id)) === JSON.stringify(PLAN.map((p) => p[0])));
ok("every step's line on the page is the planned English line", PLAN.every(([id, say], i) => v.steps[i].say === say));
ok("Aide's side finds the same step and line", card.step()?.step === "voice" && card.line() === PLAN[0][1]);
ok("no step is an example run", !v.steps.some((s: any) => s.example || s.url));

// ---- step 2: restart and continue (walk 1 -> 2 first)
v = await post("/api/firstrun", { next: "voice" });
ok("Next moves voice -> see", v.step === "see");
const stale = await post("/api/firstrun", { next: "voice" });
ok("a Next for a step the page already left does nothing (no double step)", stale.step === "see");
const asked = await post("/api/firstrun/ask", { ask: "microphone" });
ok("the voice step can ask the helper for the microphone", asked.ok === true && JSON.parse(readFileSync(join(AIDE, "me", "permissions-ask.json"), "utf8")).ask === "microphone");

// Aide's side says each step once; collect what it says
const spoken: string[] = [];
const stopWatch = T.watch((l: string) => spoken.push(l), 25);
const until = async (cond: () => boolean, ms = 3000) => { for (let i = 0; i < ms / 25 && !cond(); i++) await new Promise((r) => setTimeout(r, 25)); return cond(); };
ok("Aide says the see step's line out loud", await until(() => spoken.includes(PLAN[1][1])), JSON.stringify(spoken));

v = await post("/api/firstrun", { restart: true });
ok("Restart Aide is noted: the page shows it is restarting, still on step 2", v.step === "see" && v.restarting === true);
// "Aide is up again": what Aide does at its start
const before = spoken.length;
ok("Aide coming back moves the page on by itself to the key step", await until(() => card.step()?.step === "key"), JSON.stringify(card.step()));
v = await get("/api/firstrun");
ok("the page sees: step 3, back, no longer restarting", v.step === "key" && v.back === true && v.restarting === false);
ok("Aide says \"I'm back.\" first, then the key step's line", await until(() => spoken.slice(before).join("|") === `I'm back.|${PLAN[2][1]}`), JSON.stringify(spoken.slice(before)));

// the other way: continue without a restart
mkdirSync(join(AIDE, "me"), { recursive: true });
v = await post("/api/firstrun", { step: "see" });
v = await post("/api/firstrun", { next: "see" });
ok("Continue (without a restart) also moves on to the key step", v.step === "key");

// ---- step 3: the key shows Listening
ok("the key is not held at first", v.listening === false);
card.keyHeld(true);
ok("holding the right Command key: the page sees Listening", (await get("/api/firstrun")).listening === true);
card.keyHeld(false);
ok("letting go: Listening goes away", (await get("/api/firstrun")).listening === false);
ok("the page lights the key itself too (right Command key code in welcome.html)", /MetaRight/.test(readFileSync(join(REPO, "command-center/cc/welcome.html"), "utf8")));

// ---- step 4 with the one Next
v = await post("/api/firstrun", { next: "key" });
ok("step 4: the page is on yours, with Aide's closing line", v.step === "yours" && card.line() === PLAN[3][1], v.step);
ok("at step 4 the user's words start the first real task", T.route("Fix the bug in my sign-up page")?.kind === "task");
ok("  and says the closing line", await until(() => spoken.includes(PLAN[3][1])));
v = await post("/api/firstrun", { step: "done" });
ok("done ends the welcome", v.active === false && v.step === "done" && card.step() === null);
ok("Aide said every line from step 2 on exactly once (it was started at step 2)", PLAN.slice(1).every(([, say]) => spoken.filter((l) => l === say).length === 1), JSON.stringify(spoken.map((s) => s.slice(0, 20))));
stopWatch();

// ---- old ids in a home's file move to the step that took their place
for (const id of ["fundraising", "answers", "apply", "fill", "coach", "dash", "roles", "review", "tour"]) {
  writeFileSync(card.stateFile(), JSON.stringify({ step: id }));
  ok(`a home stopped on the cut step "${id}" is at the last step (page and Aide agree)`, card.step()?.step === "yours" && card.line() === PLAN[3][1] && (await get("/api/firstrun")).step === "yours");
}
writeFileSync(card.stateFile(), JSON.stringify({ step: "welcome" }));
ok("an old \"welcome\" file means the voice step", (await get("/api/firstrun")).step === "voice");
writeFileSync(card.stateFile(), JSON.stringify({ step: "ask", path: "scratch" }));
const askRoute = T.route("build me a bakery website"), askStep = (await get("/api/firstrun")).step; // (the page's first read moves the file to the key step)
ok("an old \"ask\" file means the key step, and the old talk still routes there", askStep === "key" && askRoute?.kind === "task", `${askStep} ${JSON.stringify(askRoute)} ${JSON.stringify(card.step())}`);

// ---- the built-in Fundraising example does not make a home "not new"
rmSync(card.stateFile(), { force: true });
mkdirSync(join(AIDE, "projects", "fundraising"), { recursive: true });
writeFileSync(join(AIDE, "projects", "fundraising", "project.json"), "{}");
ok("a home with only the Fundraising example is still a first run (page and Aide agree)", (await get("/api/firstrun")).step === "voice" && card.step()?.step === "voice");
rmSync(card.stateFile(), { force: true });
mkdirSync(join(AIDE, "projects", "mine"), { recursive: true });
writeFileSync(join(AIDE, "projects", "mine", "project.json"), "{}");
ok("a home with the user's own project is not a first run", card.step() === null && (await get("/api/firstrun")).active === false);
rmSync(join(AIDE, "projects", "mine"), { recursive: true, force: true });
ok("the installer starts a new home at the voice step", /"step":"voice"/.test(readFileSync(join(REPO, "install/install.sh"), "utf8")));

// ---- no screenshot before Screen Recording is on
const perms = (screen_: boolean) => writeFileSync(join(AIDE, "me", "permissions.json"), JSON.stringify({ accessibility: true, screen: screen_, microphone: "authorized", speech: "authorized" }));
writeFileSync(card.stateFile(), JSON.stringify({ step: "key" }));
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

// ---- the page itself
const html = await (await fetch(BASE + "/welcome")).text();
ok("/welcome serves the new page (Restart Aide, ways to skip, no Korean)", /Restart Aide/.test(html) && /data-next/.test(html) && !/[가-힣]/.test(html));
const ring = await (await fetch(BASE + "/welcome-ring.js")).text();
ok("the big ring's script is served, with no Korean", /ensoOrb/.test(ring) && !/[가-힣]/.test(ring));
ok("no Next or Continue button: confirmed steps move on by themselves", !/>(Next|Continue)</.test(html));
ok("the helper does not ask on a key press while step 1 is the one asking", /welcomeAsks\(\) \{ return false \}/.test(readFileSync(join(REPO, "helper/Sources/fnhelper/main.swift"), "utf8")));
ok("the Mac app notes the talk key press for the page", /Perms\.talkKey\(held: !isRelease\)/.test(readFileSync(join(REPO, "helper/Sources/fnhelper/main.swift"), "utf8")));
ok("the page holds nothing of the cut tour", !/iframe|fundraising|demo\/apply|Watch again/i.test(html));
ok("python: no first-run test debris", spawnSync("python3", ["-c", "import ast,sys;ast.parse(open(sys.argv[1]).read())", join(REPO, "command-center/cc/firstrun.py")]).status === 0);

// ---- the page's own script on a stand-in page
const { runInNewContext } = await import("node:vm");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const askFile = join(AIDE, "me", "permissions-ask.json");
const allow = (p: object) => writeFileSync(join(AIDE, "me", "permissions.json"), JSON.stringify({ accessibility: false, screen: false, microphone: "notDetermined", speech: "notDetermined", ...p }));
let close = () => {};
async function openPage() {
  close();
  writeFileSync(card.stateFile(), JSON.stringify({ step: "voice" })); rmSync(askFile, { force: true }); allow({});
  const heard: Record<string, ((e: any) => void)[]> = {}, timers: any[] = [], classes = new Set<string>(), els: Record<string, any> = {};
  const el = () => ({ innerHTML: "", textContent: "", dataset: {} as any, classList: { toggle() {} }, style: { setProperty() {} }, focus() {} });
  const get = (id: string) => (["main", "ring", "stepof"].includes(id) || els.main?.innerHTML.includes(`id="${id}"`)) ? (els[id] ??= el()) : null;
  const on = (type: string, f: (e: any) => void) => (heard[type] ??= []).push(f);
  const win: any = { innerWidth: 1440, innerHeight: 800 };
  const location = { href: "", search: "", replace(u: string) { this.href = u; } };
  runInNewContext(script, {
    window: Object.assign(win, { addEventListener: on }), addEventListener: on, innerWidth: 1440, innerHeight: 800, location, CSS: { escape: String }, console, Date, Math, JSON,
    document: { hidden: false, activeElement: null, addEventListener: on, getElementById: get, querySelector: () => null, documentElement: { style: { setProperty() {} } },
      body: { classList: { toggle: (c: string, v: boolean) => (v ? classes.add(c) : classes.delete(c)) } } },
    fetch: (u: string, o?: object) => fetch(BASE + u, o), setTimeout: (f: () => void, ms: number) => { const t = setTimeout(f, ms); timers.push(t); return t; }, setInterval: (f: () => void, ms: number) => { const i = setInterval(f, ms); timers.push(i); return i; },
  });
  close = () => timers.forEach(clearTimeout); // (clears the intervals too: a closed page moves nothing on)
  const fire = (type: string, e: object) => (heard[type] ?? []).forEach((f) => f({ preventDefault() {}, ...e }));
  const page = {
    text: () => String(els.main?.innerHTML ?? ""), lit: () => classes.has("lit"), step: () => String(win.__firstrun?.v?.step ?? ""), ring: () => els.ring?.dataset.m, at: () => location.href,
    key: (type: "keydown" | "keyup", code = "MetaRight") => fire(type, { code }),
    hold: async (ms = 700) => { page.key("keydown"); await sleep(ms); page.key("keyup"); },
    click: (attr: string, data: object = {}) => fire("click", { target: { closest: (s: string) => (s === `[${attr}]` ? { dataset: data, disabled: false } : null) } }),
  };
  await until(() => page.text() !== "");
  return page;
}
const wait = (f: () => boolean) => until(f, 9000);

// an installed Mac: right Command arrives as F18, or only as the Mac app's own record of the press (helper Perms.talkKey)
const keyFile = join(AIDE, "me", "first-run-key.json");
const record = (held: boolean) => writeFileSync(keyFile, JSON.stringify({ held, at: new Date().toISOString() }));
for (const [name, mic] of [["not asked", {}], ["allowed", { microphone: "authorized", speech: "authorized" }]] as const) {
  const fresh = async () => { rmSync(keyFile, { force: true }); const q = await openPage(); allow(mic); await sleep(900); return q; };
  let q = await fresh();
  ok(`page, microphone ${name}: black with no press`, !q.lit());
  q.key("keydown", "F18"); await sleep(400);
  ok(`page, microphone ${name}: holding F18 turns the screen white`, q.lit());
  q.key("keyup", "F18");
  q = await fresh();
  record(true);
  ok(`page, microphone ${name}: the Mac app's record of a hold turns it white`, await wait(() => q.lit()));
  if (name === "not asked") ok("page: with the app's record too, the reason shows before the Mac is asked", !existsSync(askFile) && /The microphone, so I can hear you/.test(q.text()), q.text());
  record(false);
  q = await fresh();
  record(true); record(false);
  ok(`page, microphone ${name}: a press that already ended turns it white too`, await wait(() => q.lit()));
}
rmSync(keyFile, { force: true });

let p = await openPage();
ok("page: step 1 opens black, with the keyboard and the hint", !p.lit() && /class="open"/.test(p.text()) && /Hold the right Command key/.test(p.text()) && /id="rcmd"/.test(p.text()), p.text().slice(0, 200));
await sleep(4200);
ok("page: the Mac is not asked while the screen is still black", !existsSync(askFile) && !p.lit());
p.key("keydown"); await sleep(400);
ok("page: holding the talk key flips the screen to white", p.lit() && !/class="open"/.test(p.text()));
p.key("keyup"); await sleep(1200);
ok("page: the line and the reason show before the Mac is asked", !existsSync(askFile) && /The microphone, so I can hear you/.test(p.text()), p.text());
ok("page: then the microphone is asked", await wait(() => existsSync(askFile)));
allow({ microphone: "authorized" }); await sleep(2600);
ok("page: it waits while the Mac's second question is open", p.step() === "voice" && /One more question/.test(p.text()), p.text());
allow({ microphone: "authorized", speech: "authorized" });
ok("page: step 1 moves on by itself once the microphone is allowed", await wait(() => p.step() === "see"), p.step());
ok("page: step 2 is white, says why before asking, and has a way past", p.lit() && /lets me see the screen/.test(p.text()) && /Skip for now/.test(p.text()));
allow({ microphone: "authorized", speech: "authorized", accessibility: true }); await wait(() => /Screen Recording turns on after a restart/.test(p.text()));
p.click("data-restart");
ok("page: a failed restart says so and can still be skipped", await wait(() => /couldn&#39;t restart/.test(p.text())) && /Skip for now/.test(p.text()), p.text());
p.click("data-next");
ok("page: Skip for now leaves step 2", await wait(() => p.step() === "key"));
await sleep(900); await p.hold(100); await sleep(2200);
ok("page: a tap too short to talk does not move step 3", p.step() === "key");
p.key("keydown"); await sleep(300);
ok("page: the ring listens while the key is held", p.ring() === "listening");
await sleep(400); p.key("keyup");
ok("page: step 3 moves on by itself once the key was used", await wait(() => p.step() === "yours"), p.step());
ok("page: step 4 has Open Command Center and the projects link", /data-open/.test(p.text()) && /data-side="projects"/.test(p.text()));
p.click("data-open");
ok("page: step 4 can be finished", await wait(() => p.at() === "/?all"));

// everything refused, and the key seen only by Aide
p = await openPage();
p.click("data-begin");
ok("page: a click starts too, if the key does not reach the page", await wait(() => p.lit()));
allow({ microphone: "denied", speech: "denied" }); await sleep(2600);
ok("page: a refused microphone stays on step 1, with the way to Settings and a way on", p.step() === "voice" && /Open System Settings/.test(p.text()) && /Go on without the microphone/.test(p.text()), p.text());
p.click("data-next");
ok("page: going on without the microphone works", await wait(() => p.step() === "see"));
p.click("data-next"); await wait(() => p.step() === "key");
card.keyHeld(true); await sleep(1600); card.keyHeld(false);
ok("page: step 3 also moves on when only Aide saw the key", await wait(() => p.step() === "yours"), p.step());
p = await openPage(); p.click("data-begin"); await wait(() => p.lit()); p.click("data-next"); await wait(() => p.step() === "see");
allow({ microphone: "authorized", speech: "authorized", accessibility: true, screen: true });
ok("page: step 2 moves on by itself when both switches are on", await wait(() => p.step() === "key"), p.step());
p.click("data-next");
ok("page: step 3 can be skipped", await wait(() => p.step() === "yours"));
close();

stop();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
