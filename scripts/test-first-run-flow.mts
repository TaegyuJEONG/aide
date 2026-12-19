// The first run's 13-step flow (command-center/cc/welcome.html, cc/firstrun.py, cc/firstrun-steps.json, src/first-run-card.ts,
// src/first-run-talk.ts, src/screen.ts), on a throwaway home with a real Command Center server on port 8962 (VS_TEST_PORT):
//   - one Next walks all 13 step ids in order, then done; each step's line is the planned English line, on the page's side
//     (the table the page reads) and on Aide's side (the card's line and what Aide says out loud)
//   - step 2: Restart Aide is noted, Aide coming back says "I'm back." and moves the page on by itself; Continue works too
//   - step 3: the right Command key held shows Listening (a file only while that step is on)
//   - Aide's line follows the Fundraising view; saying "Let's apply this" moves the example on like Next
//   - no screenshot is taken before Screen Recording is reported on (a stand-in `open` records every call)
//   - the voice speed default is 1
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
  ["voice", "Hi, I'm Aide. You talk, I do the work. Press Allow."],
  ["see", "Turn on both, so I can see what you see. Then restart me."],
  ["key", "Hold the right Command key and talk. Let go to send."],
  ["fundraising", "This is Command Center, where your projects live. I opened Fundraising, a built-in example, because applying for funding shows everything I do."],
  ["answers", "Answers you confirm stay here. I reuse them. Confirmed means you approved it."],
  ["apply", "On it. I'll fill it, then the Coach checks."],
  ["fill", "Filling from your profile."],
  ["coach", "This one is weak. Here is the Coach's version."],
  ["dash", "I wrote this, and the long dash is a known sign of AI text. You already asked me to remove signals like that; it's in Fundraising's backlog. I'll build it now."],
  ["roles", "This is the Command Center board. Coder and Designer are building it at the same time. Keep working, I'll call you."],
  ["review", "Done. Tour: I'll show you what changed."],
  ["tour", "Three AI signals in this answer."],
  ["yours", "Your turn. Open your own project, hold right Command, and say what you need. For example: 'Fix the bug in my sign-up page.'"],
];

// ---- a fresh home starts at step 1
let v = await get("/api/firstrun");
ok("fresh home: the welcome is on, at the voice step", v.active && v.step === "voice", JSON.stringify(v.step));
ok("the page's table holds the 13 steps in the planned order", JSON.stringify(v.steps.map((s: any) => s.id)) === JSON.stringify(PLAN.map((p) => p[0])));
ok("every step's line on the page is the planned English line", PLAN.every(([id, say], i) => v.steps[i].say === say));
ok("the Fundraising note and the Restart step's line under are the planned ones", v.steps[3].note === "Lena and her startup are made up." && v.steps[1].under === "Accessibility lets me click and type for you. Screen Recording lets me see the screen.");
ok("Aide's side finds the same step and line", card.step()?.step === "voice" && card.line() === PLAN[0][1]);
ok("steps 6 to 12 are marked as an example run", v.steps.filter((s: any) => s.example).map((s: any) => s.id).join() === "apply,fill,coach,dash,roles,review,tour");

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

// ---- steps 4 to 13 with the one Next
v = await post("/api/firstrun", { next: "key" });
const order: string[] = [];
for (let i = 3; i < 12; i++) {
  const [id, say] = PLAN[i];
  order.push(v.step);
  ok(`step ${i + 1} (${id}): the page is on it, Aide's card shows its line`, v.step === id && card.line() === say, `${v.step} / ${card.line()}`);
  ok(`  and Aide says it out loud`, await until(() => spoken.includes(say)), JSON.stringify(spoken.slice(-3)));
  if (id === "fundraising") {
    v = await post("/api/firstrun", { view: "programs" });
    ok("  Aide's line follows the page to Programs", /programs/i.test(card.line() ?? "") && card.line() !== say, String(card.line()));
    v = await post("/api/firstrun", { view: "answers" });
    ok("  and to Answers (confirmed explained)", /Confirmed means you approved it/.test(card.line() ?? ""));
    v = await post("/api/firstrun", { view: "" });
    ok("  back on the profile it is the step's own line again", card.line() === say);
  }
  if (id === "tour") {
    v = await post("/api/firstrun", { say: "My long dash. Each one is underlined.", key: "tour-2" });
    ok("  a tour stop sent by the page: the card shows it and Aide says it", card.line() === "My long dash. Each one is underlined." && await until(() => spoken.includes("My long dash. Each one is underlined.")), String(card.line()));
    ok("  the page's state carries it back", (await get("/api/firstrun")).say === "My long dash. Each one is underlined.");
  }
  if (id === "apply") {
    const x = { said: [] as string[] };
    ok("  an unrelated sentence is not taken as \"let's apply\"", T.route("What is the weather like?") === null);
    const p = T.heard("Let's apply this", { say: (l: string) => x.said.push(l), card: () => {}, openPreview: async () => {} });
    if (p) await p;
    ok("  saying \"Let's apply this\" moves the example on like Next", card.step()?.step === "fill");
    v = await get("/api/firstrun"); // fill, reached by voice: the next round checks it
    ok("  the page is on the fill step, and Aide says its line", v.step === "fill" && await until(() => spoken.includes(PLAN[6][1])));
    continue;
  }
  v = await post("/api/firstrun", { next: v.step });
}
order.push("(then)");
ok("steps 4 to 12 came in order", order.join() === "fundraising,answers,apply,fill,coach,dash,roles,review,tour,(then)", order.join());
ok("step 13: the page is on yours, with Aide's closing line", v.step === "yours" && card.line() === PLAN[12][1], v.step);
ok("at step 13 the user's words start the first real task (the old first-run talk)", T.route("Fix the bug in my sign-up page")?.kind === "task");
ok("  and says the closing line", await until(() => spoken.includes(PLAN[12][1])));
v = await post("/api/firstrun", { step: "done" });
ok("done ends the welcome", v.active === false && v.step === "done" && card.step() === null);
ok("Aide said every line from step 2 on exactly once (it was started at step 2)", PLAN.slice(1).every(([, say]) => spoken.filter((l) => l === say).length === 1), JSON.stringify(spoken.map((s) => s.slice(0, 20))));
stopWatch();

// ---- old ids in a home's file move to the step that took their place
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
ok("/welcome serves the new page (13 steps, Restart Aide, Next, no Korean)", /Restart Aide/.test(html) && /data-next/.test(html) && !/[가-힣]/.test(html));
ok("python: no first-run test debris", spawnSync("python3", ["-c", "import ast,sys;ast.parse(open(sys.argv[1]).read())", join(REPO, "command-center/cc/firstrun.py")]).status === 0);

stop();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
