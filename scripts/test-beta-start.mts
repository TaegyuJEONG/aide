// The real beta's start (scripts/preview/run.mts --real): what it may empty, and that it leaves the everyday Aide alone.
// Everything runs on a throwaway home that only looks like a real one, with a stand-in claude and gh.
//
//   npx tsx scripts/test-beta-start.mts
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MARK, prepare, refusal } from "./preview/beta-home.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "aide-beta-test-")));
const HOME = join(ROOT, "home"), BIN = join(ROOT, "bin");
let n = 0;
const ok = (name: string) => console.log(`ok ${++n} ${name}`);
const put = (f: string, body: string) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); };
const tree = (d: string): string[] => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => `${join(e.parentPath, e.name)}:${readFileSync(join(e.parentPath, e.name), "utf8")}`).sort();

// ---------- a home that looks like a real one ----------
for (const d of [HOME, BIN]) mkdirSync(d, { recursive: true });
put(join(HOME, ".aide", "me", "me.json"), '{"name":"the everyday Aide"}');
put(join(HOME, ".aide", "me", "journal.jsonl"), '{"title":"yesterday"}\n');
put(join(HOME, "aide", "README.md"), "code");
put(join(HOME, ".claude", "settings.json"), "{}");
const PROJECT = join(HOME, "code", "bird-log");
put(join(PROJECT, "index.html"), "<h1>Bird log</h1>");
put(join(HOME, ".claude", "projects", PROJECT.replace(/[^A-Za-z0-9]/g, "-"), "11111111-1111-4111-8111-111111111111.jsonl"),
  JSON.stringify({ type: "user", cwd: PROJECT, timestamp: new Date().toISOString(), message: { role: "user", content: "Add a list of birds." } }) + "\n");
const DAILY = tree(join(HOME, ".aide")), CODE = tree(join(HOME, "aide")), SETTINGS = readFileSync(join(HOME, ".claude", "settings.json"), "utf8");

// ---------- what may be emptied: first, and on its own ----------
for (const [name, dir] of [["the home folder", HOME], ["a folder that holds the home", ROOT], ["the root", "/"], ["the everyday Aide's memory", join(HOME, ".aide")],
  ["a folder inside it", join(HOME, ".aide", "beta")], ["the same in other letters", join(HOME, ".AIDE")], ["Aide's code", join(HOME, "aide")], ["Claude Code's folder", join(HOME, ".claude")],
  ["a folder with other files", PROJECT], ["nothing", ""]] as const) {
  assert.notEqual(refusal(dir, { home: HOME }), "", name);
  assert.throws(() => prepare(dir, { home: HOME }), /Nothing was changed/, name);
}
for (const name of ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures", "Public"]) {
  mkdirSync(join(HOME, name), { recursive: true }); // empty
  for (const dir of [join(HOME, name), join(HOME, name.toLowerCase())]) assert.throws(() => prepare(dir, { home: HOME }), /Nothing was changed/, dir);
  assert.deepEqual(readdirSync(join(HOME, name)), [], name);
}
symlinkSync(join(HOME, ".aide"), join(HOME, "linked"));
assert.throws(() => prepare(join(HOME, "linked"), { home: HOME }), /Nothing was changed/);
symlinkSync(HOME, join(ROOT, "way-home"));
assert.throws(() => prepare(join(ROOT, "way-home", ".aide"), { home: HOME }), /Nothing was changed/);
assert.deepEqual(tree(join(HOME, ".aide")), DAILY);
assert.deepEqual(tree(join(HOME, "aide")), CODE);
ok("the home folder, ~/.aide and anything the beta did not make are refused, and nothing changes");

const BETA = join(HOME, ".aide-beta");
prepare(BETA, { home: HOME });
assert.ok(existsSync(join(BETA, MARK)));
put(join(BETA, "aide", "me", "first-run.json"), "{}");
symlinkSync(join(HOME, ".aide"), join(BETA, "aide", "link-out"));
prepare(BETA, { home: HOME, keep: true });
assert.ok(existsSync(join(BETA, "aide", "me", "first-run.json")));
prepare(BETA, { home: HOME });
assert.deepEqual(readdirSync(BETA), [MARK]);
assert.deepEqual(tree(join(HOME, ".aide")), DAILY);
ok("its own folder is emptied at a fresh start, kept with --continue, and a link inside is not followed");
const moved = join(HOME, "other");
mkdirSync(moved);
writeFileSync(join(moved, MARK), readFileSync(join(BETA, MARK)));
put(join(moved, "mine.txt"), "mine");
assert.throws(() => prepare(moved, { home: HOME }));
assert.ok(existsSync(join(moved, "mine.txt")));
ok("a marker copied into another folder does not make that folder the beta's");

// ---------- the start itself ----------
const stand = (name: string, body: string) => { writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`); chmodSync(join(BIN, name), 0o755); };
const SIGNED = join(ROOT, "signed-in");
stand("claude", `case "$1 $2" in
  "auth status") if [ -e "${SIGNED}" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi; exit 0;;
  "mcp list") exit 0;;
  "plugin list") echo '[]'; exit 0;;
esac
exec "${process.execPath}" "${join(REPO, "scripts/preview/claude-stand-in.mjs")}" "$@"`);
for (const x of ["gh", "open", "osascript", "launchctl", "security"]) stand(x, `echo "${x} $*" >> "${join(ROOT, "mac-calls.log")}"; exit 1`);
const env: Record<string, string> = { HOME, PATH: [BIN, dirname(process.execPath), "/usr/bin", "/bin"].join(":"), TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8", VS_CLAUDE: join(BIN, "claude"),
  VS_BETA_RECHECK_MS: "200", AIDE_HOME: join(HOME, ".aide"), CC_DATA: join(HOME, ".aide", "command-center") }; // what an everyday Aide would have set
assert.ok(env.HOME.startsWith(ROOT), "never the real home");
type Run = { c: ChildProcess; out: () => string; url: () => Promise<string>; stop: () => Promise<void> };
const running = new Set<ChildProcess>();
function start(...more: string[]): Run {
  let out = "";
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/preview/run.mts", "--real", ...more], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
  running.add(c);
  c.stdout!.on("data", (d) => (out += d));
  c.stderr!.on("data", (d) => (out += d));
  const gone = new Promise<void>((done) => c.on("close", () => { running.delete(c); done(); }));
  const until = async (re: RegExp) => { for (let i = 0; i < 600; i++) { const m = re.exec(out); if (m) return m[1]; if (c.exitCode !== null) break; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`no ${re} in: ${out}`); };
  return { c, out: () => out, url: () => until(/Aide beta is ready: (\S+)/), stop: async () => { c.kill("SIGHUP"); await gone; } };
}
const get = async (u: string) => (await fetch(u)).text();
const state = async (u: string) => (await (await fetch(`${u}state`)).json()) as any;
const post = async (u: string, b: unknown) => (await fetch(`${u}act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })).status;
/** A Chrome that shows no window, for one page */
async function browser() {
  const port = 9400 + Math.floor(Math.random() * 90), chrome = spawn(process.env.VS_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ["--headless=new", "--mute-audio", "--use-mock-keychain", "--password-store=basic", "--no-first-run", `--user-data-dir=${join(ROOT, `chrome-${port}`)}`, `--remote-debugging-port=${port}`, "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
  running.add(chrome);
  let target: any;
  for (let i = 0; i < 100 && !target; i++) { await new Promise((r) => setTimeout(r, 100)); try { target = ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]).find((x) => x.type === "page"); } catch {} }
  const ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map<number, (m: any) => void>(), errors: string[] = [];
  let id = 0;
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id) waiting.get(m.id)?.(m); else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
  await new Promise((r) => { ws.onopen = r; });
  const cdp = (method: string, params: object = {}) => new Promise<any>((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression: string) => (await cdp("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
  await cdp("Runtime.enable"); await cdp("Page.enable");
  return { ws, chrome, errors, cdp, js };
}
try {
  rmSync(BETA, { recursive: true, force: true });
  let run = start();
  for (let i = 0; i < 600 && !/^http:\/\//m.test(run.out()); i++) await new Promise((r) => setTimeout(r, 100));
  const waitAt = /^(http:\/\/\S+)$/m.exec(run.out())?.[1] ?? assert.fail(run.out());
  assert.match(await get(waitAt), /Claude Code is signed out/);
  assert.ok(!existsSync(BETA), "nothing is written before Claude Code is there");
  ok("signed out: a plain page says what to do, and nothing is written");
  writeFileSync(SIGNED, "");
  const url = await run.url();
  assert.equal(url, waitAt, "the same address goes on");
  assert.match(run.out(), /uses your own Claude Code and your own projects/);
  assert.match(await get(url), /window\.AIDE_REAL=true/);
  const s = await state(url);
  assert.equal(s.real, true);
  assert.equal(s.place, "voice/");
  ok("signed in: the walk starts at its first screen, on the real home");

  { // the page itself, in a browser that shows no window: no script error, and it gets past the first screen
    const { ws, chrome, errors, cdp, js } = await browser();
    await cdp("Page.navigate", { url });
    for (let i = 0; i < 100 && !(await js("!!document.querySelector('#go')?.getClientRects().length")); i++) await new Promise((r) => setTimeout(r, 100));
    const at = await js("(()=>{const r=document.querySelector('#go')?.getBoundingClientRect();return r&&r.width?{x:r.left+r.width/2,y:r.top+r.height/2}:{x:700,y:400}})()");
    for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
    for (let i = 0; i < 300; i++) {
      const now = await state(url);
      if (now.place === "name/") break;
      if (now.ask) await post(url, { allow: now.ask.what });
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.deepEqual(errors, []);
    assert.equal((await state(url)).place, "name/", "the real walk reaches the name step");
    if (process.env.SHOT) writeFileSync(process.env.SHOT, Buffer.from((await cdp("Page.captureScreenshot", { format: "jpeg", quality: 55 })).result.data, "base64"));
    ws.close(); chrome.kill("SIGKILL");
    ok("the page has no script error and the walk gets to the name step, microphone answered on the page");
  }

  { // no route opens the Mac's own System Settings: the everyday Aide is in those lists
    const macCalls = () => existsSync(join(ROOT, "mac-calls.log")) ? readFileSync(join(ROOT, "mac-calls.log"), "utf8") : "";
    for (const pane of ["accessibility", "screen", "files", "automation", "microphone"]) await fetch(`${url}api/open-settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pane }) });
    await new Promise((r) => setTimeout(r, 500));
    assert.doesNotMatch(macCalls(), /systempreferences/);
    ok("asking for System Settings opens nothing on the Mac: the switches are the page's own");
  }

  assert.equal((await fetch(`${url}api/costs`)).status, 200);
  assert.equal((await fetch(`${url}api/aide/events`)).status, 204);

  assert.equal(await post(url, { jump: "b3" }), 400);
  assert.equal(await post(url, { jump: "b0" }), 400);
  assert.equal(await post(url, { reset: true }), 400);
  assert.equal(await post(url, { chosen: "cv", path: "~/Documents/x.pdf" }), 400);
  assert.equal((await fetch(`${url}proj/bird-log/index.html`)).status, 404);
  assert.equal((await fetch(`${url}sample/index.html`)).status, 404);
  ok("the sample's jumps and pages are not there");
  for (const what of ["made-up", "soup", "Lena-CV", "sam-sample"]) assert.ok(!tree(join(BETA, "aide", "me")).join("\n").toLowerCase().includes(what.toLowerCase()), what);
  for (const f of ["things.json", "reach.json", "kit.json"]) assert.ok(!existsSync(join(BETA, "aide", "me", f)), f);
  ok("no made-up files of the sample are written");
  const conn = async () => (await (await fetch(`${url}api/aide/connectors`)).json()) as any;
  let c = await conn();
  for (let i = 0; i < 100 && c.running; i++) { await new Promise((r) => setTimeout(r, 200)); c = await conn(); }
  assert.equal(c.running, false, "never 'Checking...' forever");
  assert.deepEqual(c.list ?? [], []);
  ok("Data sources asks the user's Claude Code, and ends also with nothing connected");

  const second = start();
  await new Promise((r) => second.c.on("close", r));
  assert.match(second.out(), /already running/);
  ok("a second start leaves the first alone");
  assert.ok(existsSync(join(BETA, "running.json")), "the second start leaves the first one's record");
  put(join(BETA, "aide", "me", "kept.txt"), "x");
  await run.stop();
  assert.ok(!existsSync(`${BETA}.lock`), "closing lets go of the lock");
  { // two at the same moment: one runs, the other says so and spoils nothing
    const two = [start("--continue"), start("--continue")];
    const lost = await Promise.race(two.map((r, i) => new Promise<number>((done) => r.c.on("close", () => done(i)))));
    assert.match(two[lost].out(), /already (running|starting)/);
    await two[1 - lost].url();
    assert.ok(existsSync(join(BETA, "running.json")));
    await two[1 - lost].stop();
    ok("two starts at the same moment: one runs, the other steps back");
  }
  assert.ok(existsSync(join(BETA, "aide", "me", "kept.txt")), "closing the window keeps the beta's data");
  run = start("--continue");
  await run.url();
  assert.ok(existsSync(join(BETA, "aide", "me", "kept.txt")));
  await run.stop();
  run = start();
  await run.url();
  assert.ok(!existsSync(join(BETA, "aide", "me", "kept.txt")));
  await run.stop();
  ok("closing keeps the data, --continue goes on, the next start is fresh");

  { // a change of the user's own project waits for Keep or Undo: the next start must not empty the only copy to undo it from
    put(join(PROJECT, "index.html"), "<h1>Bird log</h1>\n<p>Birds I have seen.</p>\n");
    const before = tree(PROJECT);
    const atPick = () => put(join(BETA, "aide", "me", "first-run.json"), JSON.stringify({ step: "start", view: "pick", name: "Robin", opened_at: new Date().toISOString(), path: "continue" }));
    const job = async (u: string) => ((await (await fetch(`${u}api/firstrun`)).json()) as any).job;
    const press = async (u: string, j: object) => assert.equal((await fetch(`${u}api/firstrun`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ job: j }) })).status, 200);
    const until = async (u: string, f: (j: any) => boolean) => { let j: any; for (let i = 0; i < 600; i++) { j = await job(u); if (j && f(j)) return j; await new Promise((r) => setTimeout(r, 100)); } return assert.fail(`job stayed at ${JSON.stringify(j)?.slice(0, 600)}`); };
    const toWords = async (u: string) => {
      await press(u, { do: "start", kind: "fix" });
      const which = await until(u, (j) => j.phase === "which" && j.projects?.length);
      await press(u, { do: "project", cwd: which.projects.find((p: any) => p.name === "bird-log").cwd });
      for (let i = 0; i < 600; i++) {
        const j = await job(u);
        if (j.phase === "words") return;
        if (j.phase === "connect") await press(u, { do: "reach", id: "github", text: "skip" });
        if (j.phase === "suggest") await press(u, { do: "say", text: "No, skip them." });
        await new Promise((r) => setTimeout(r, 300));
      }
      assert.fail(`no words: ${JSON.stringify(await job(u))}`);
    };
    run = start();
    let at = await run.url();
    atPick();
    await toWords(at);
    await press(at, { do: "say", text: "Change the title to Birds I saw." });
    await until(at, (j) => j.phase === "look");
    const changed = tree(PROJECT);
    assert.notDeepEqual(changed, before, "the project was changed");
    await run.stop(); // the window is closed at "Keep it, or undo it?"
    run = start();
    at = await run.url();
    assert.match(run.out(), /still waits for Keep or Undo/);
    assert.match(await get(at), /AIDE_HELD="A change in your project still waits/);
    assert.equal((await job(at)).phase, "look");
    assert.deepEqual(tree(PROJECT), changed);
    await press(at, { do: "undo" });
    await until(at, (j) => j.phase === "next");
    assert.deepEqual(tree(PROJECT), before, "undo after a restart puts the files back exactly");
    await run.stop();
    run = start();
    at = await run.url();
    assert.doesNotMatch(run.out(), /goes on where you were/);
    assert.ok(!(await job(at))?.kind, "nothing waits: a fresh start");
    await run.stop();
    ok("closed at Keep or Undo: the next start goes on there, Undo puts the files back exactly, and then a start is fresh");

    env.VS_FIRST_RUN_PACE = "4"; // slow enough to close the window while the change is being made
    for (const signal of ["SIGHUP", "SIGKILL"] as const) {
      run = start();
      at = await run.url();
      atPick();
      await toWords(at);
      await press(at, { do: "say", text: "Change the title to Birds I saw." });
      await until(at, (j) => j.phase === "working");
      await new Promise((r) => setTimeout(r, 1500));
      run.c.kill(signal);
      await new Promise((r) => setTimeout(r, 2500));
      run = start();
      at = await run.url();
      assert.match(run.out(), /goes on where you were/, signal);
      const j = await until(at, (x) => x.phase === "look" || x.phase === "next");
      if (j.phase === "look") { await press(at, { do: "undo" }); await until(at, (x) => x.phase === "next"); }
      assert.deepEqual(tree(PROJECT), before, `${signal}: the files are as before`);
      await run.stop();
    }
    delete (env as Record<string, string>).VS_FIRST_RUN_PACE;
    ok("closed or cut off in the middle of a change: the next start goes on there, and the files come back");
  }

  { // no line and no page text of the real beta asks for the talk key: the user's everyday Aide hears that key
    const ASKS = /right Command|hold the|the key\b|hold Space/i;
    put(join(ROOT, "typed", "me", "permissions.json"), '{"typed":true}');
    process.env.AIDE_HOME = join(ROOT, "typed");
    const { typing } = await import("../src/first-run-card.ts");
    const table = JSON.parse(readFileSync(join(REPO, "command-center/cc/firstrun-steps.json"), "utf8")).steps as any[];
    for (const l of table.flatMap((s) => [s.say, ...Object.values(s.views ?? {})])) assert.doesNotMatch(typing(String(l ?? "")), ASKS);
    run = start();
    await run.url();
    await run.stop();
    put(join(BETA, "aide", "me", "first-run.json"), JSON.stringify({ step: "see", view: "esc", name: "Robin", opened_at: new Date().toISOString() }));
    put(join(BETA, "aide", "me", "permissions.json"), JSON.stringify({ accessibility: true, screen: true, microphone: "authorized", speech: "authorized", typed: true }));
    run = start("--continue");
    const url = await run.url();
    const { ws, chrome, errors, cdp, js } = await browser();
    await cdp("Page.navigate", { url });
    const words = () => js("document.body.innerText + ' ' + (document.querySelector('#frame')?.contentDocument?.body.innerText ?? '')") as Promise<string>;
    const at = async (place: string) => { for (let i = 0; i < 300 && (await state(url)).place !== place; i++) await new Promise((r) => setTimeout(r, 100)); assert.equal((await state(url)).place, place, await words()); await new Promise((r) => setTimeout(r, 1500)); };
    await at("see/esc");
    assert.match(await words(), /to close Aide/);
    assert.doesNotMatch(await words(), ASKS);
    assert.doesNotMatch((await state(url)).line, ASKS);
    await js("document.activeElement?.blur()");
    for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await at("see/back");
    assert.match(await words(), /Click the pen to bring Aide back/);
    assert.doesNotMatch(await words(), ASKS);
    assert.doesNotMatch((await state(url)).line, ASKS);
    await js("document.querySelector('#frame').contentDocument.querySelector('#bring').click()");
    await at("see/ready");
    assert.doesNotMatch(await words(), ASKS);
    assert.deepEqual(errors, []);
    ws.close(); chrome.kill("SIGKILL");
    await run.stop();
    ok("no line or page text asks for the talk key, and Aide is closed and brought back without it");
  }

  run = start("--beta-dir", join(HOME, ".aide"));
  await new Promise((r) => run.c.on("close", r));
  assert.match(run.out(), /Nothing was changed/);
  assert.deepEqual(tree(join(HOME, ".aide")), DAILY);
  assert.deepEqual(tree(join(HOME, "aide")), CODE);
  assert.equal(readFileSync(join(HOME, ".claude", "settings.json"), "utf8"), SETTINGS);
  assert.ok(!existsSync(join(ROOT, "mac-calls.log")) || !/launchctl/.test(readFileSync(join(ROOT, "mac-calls.log"), "utf8")));
  ok("the everyday Aide's memory, its code and Claude Code's settings are as before");
} finally {
  for (const c of running) c.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 300));
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(`\nAll ${n} checks passed.`);
