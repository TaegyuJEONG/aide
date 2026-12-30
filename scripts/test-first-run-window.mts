// The practice form in a window of Aide's own browser, Command Center in its own tab: two separate, unseen, silent browsers.
//   npx tsx scripts/test-first-run-window.mts        (SHOTS=folder keeps pictures)
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url))), CCD = join(ROOT, "command-center");
const port = () => new Promise<number>((d) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => d(p)); }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HOME = mkdtempSync(join(tmpdir(), "aide-window-")), AIDE_HOME = join(HOME, ".aide"), PORT = await port(), BASE = `http://127.0.0.1:${PORT}/`;
mkdirSync(join(AIDE_HOME, "me"), { recursive: true });
Object.assign(process.env, { HOME, AIDE_HOME, VS_CC_URL: BASE, VS_FORM_HEADLESS: "1", VS_LOCALE: "en", CC_DIR: CCD, AIDE_RUNNING_FILE: "", CC_DATA: join(HOME, "cc"), CC_NO_REFRESH: "1", AIDE_URL: "http://127.0.0.1:9" });
const put = (o: object) => writeFileSync(join(AIDE_HOME, "me/first-run.json"), JSON.stringify(o));
put({ step: "project", view: "kit", name: "Sam", started_at: new Date().toISOString(), opened_at: new Date().toISOString() });
const kids: ChildProcess[] = [];
let fails = 0;
const ok = (c: unknown, name: string, more = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${name}${c ? "" : `  ${more}`}`); if (!c) fails++; };
/** a page seen over CDP */
async function page(cdp: number, has: string) {
  const t = (await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json()).filter((x: any) => x.type === "page" && x.url.includes(has));
  if (!t[0]) return { n: 0, js: async (_: string): Promise<any> => null, shot: async (_: string) => {} };
  const send = (method: string, params: object) => new Promise<any>((d) => { const ws = new WebSocket(t[0].webSocketDebuggerUrl); ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params })); ws.onmessage = (m) => { ws.close(); d(JSON.parse(String(m.data)).result); }; ws.onerror = () => d(null); });
  return { n: t.length, js: async (e: string): Promise<any> => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }))?.result?.value,
    shot: async (name: string) => { if (!process.env.SHOTS) return; const r = await send("Page.captureScreenshot", { format: "png" }); if (r) writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(r.data, "base64")); } };
}
const until = async (f: () => Promise<any>, ms = 15000) => { for (let i = 0; i < ms / 150; i++) { const v = await f().catch(() => null); if (v) return v; await sleep(150); } return null; };
try {
  kids.push(spawn("python3", ["-m", "cc.server", "--port", String(PORT)], { cwd: CCD, stdio: "ignore" }));
  await until(async () => (await fetch(`${BASE}api/firstrun`)).ok);
  const UP = await port();
  kids.push(spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--mute-audio", "--use-mock-keychain", "--no-first-run", `--user-data-dir=${join(HOME, "user")}`, `--remote-debugging-port=${UP}`, "--window-size=1300,860", `${BASE}welcome`], { stdio: "ignore" }));
  const C = await import("../src/first-run-card.js"), T = await import("../src/first-run-talk.js"), W = await import("../src/first-run-window.js"), B = await import("../src/first-job-form-browser.js"); const { pressCard } = await import("../src/first-run-buttons.js");
  ok(["apply/", "apply/go", "apply/fill", "change/", "yours/ready", "yours/t1", "yours/gone"].every((k) => W.wantAt(k) === "front") && ["apply/facts", "apply/skill", "build/ask"].every((k) => W.wantAt(k) === "behind") && W.wantAt("start/pick") === "closed", "where the window is in front, behind and closed");
  let quiet = 0;
  T.watch(() => { quiet = Date.now() + 2500; }, 100, { speaking: () => Date.now() < quiet });
  W.follow(150);
  const at = () => { const s = C.step(); return s ? C.keyOf(s) : "done"; }, reach = (k: string, ms?: number) => until(async () => at() === k, ms);
  const user = () => page(UP, "/welcome"), form = async () => page(await B.port(), "/demo/apply");
  const cc = () => user().then((p) => p.js(`JSON.stringify([document.title, document.getElementById("f-cc").className, document.getElementById("f-form").className, document.getElementById("f-form").getAttribute("src")])`));
  const stays = '["Command Center","on","",null]';

  ok(await reach("apply/go"), "the walk reaches the form", at());
  ok(await until(async () => (await (await form()).js(`!document.getElementById("ask").hidden && document.getElementById("ask").innerText`))?.includes("Apply to this for me.")), "the form's window says what to say");
  ok((await cc()) === stays, "Command Center stays in its own tab", String(await cc()));
  await (await user()).shot("1-command-center"); await (await form()).shot("1-form");
  C.move("apply/go", "apply/fill");
  await sleep(6000); await (await form()).shot("2-filling");
  ok((await cc()) === stays, "also while the form is filled", String(await cc()));
  ok(await reach("apply/filled", 25000), "the filling ends and the walk hears it", at());
  ok(/^1[01] of 12 filled/.test(await (await form()).js(`document.getElementById("count").textContent`)), "the boxes were filled in that window");
  ok(await reach("change/", 25000), "Settings, then back to the form", at());
  ok(await until(async () => (await (await form()).js(`document.getElementById("ask").innerText`))?.includes("Remove the AI")), "the next words to say are there");
  await (await form()).shot("3-change");
  C.move("change/", "change/two");
  ok(await reach("yours/ready", 15000), "the agents are done: Tour is the user's to press", at());
  const lit = async (n: number) => until(async () => (await (await form()).js(`document.getElementById("tn").textContent + document.getElementById("tspot").className`)) === `${n}/5on`);
  await sleep(1500); await (await form()).shot("4a-before-tour");
  ok((await (await form()).js(`document.getElementById("tspot").className`)) === "", "nothing is lit before Tour is pressed");
  const tour = () => pressCard("show", "Designer", { deps: { say: () => {} } as any, quiet: () => {} });
  tour();
  ok(await lit(1), "Tour: the Coder's count is lit"); await (await form()).shot("4b-count");
  ok(await lit(2), "then the Designer's marks"); await (await form()).shot("4c-marks");
  ok(await reach("yours/t4", 15000), "then Fix all", at());
  ok(await until(async () => (await form()).js(`!!document.querySelector('[data-fixall="make"]') && document.getElementById("tspot").className === "on"`)), "Fix all is lit in that window");
  await sleep(600); await (await form()).shot("4-fix-all");
  tour(); ok(await lit(1), "Tour again: from the first part"); ok(await reach("yours/t4", 15000) && await lit(4), "and on to Fix all again", at());
  await (await form()).js(`document.querySelector('[data-fixall="make"]').click()`);
  ok(await reach("yours/gone", 5000), "a press there moves the walk on", at());
  ok((await form()).n === 1, "there was one form window all along");
  // the Tour's stops, one after the other and none skipped
  put({ step: "yours", view: "ready", name: "Sam", opened_at: new Date().toISOString() });
  await (await user()).js("location.reload()"); // as the guide bar's Back does
  await sleep(2500); T.untell("yours/t1", "yours/t2", "yours/t4"); C.move("yours/ready", "yours/t1");
  ok(await reach("yours/t4", 15000), "after a reload the Tour goes on by itself to Fix all", at());
  ok(await until(async () => (await (await form()).js(`document.getElementById("tn").textContent + document.getElementById("tspot").className`)) === "4/5on"), "Fix all is lit in that window");
  // closed by the user: the form is shown in the page, so the walk never stands still
  put({ step: "apply", view: "go", name: "Sam", opened_at: new Date().toISOString() });
  await reach("apply/go"); await sleep(1500);
  const list = (await B.call("Target.getTargets")).targetInfos.find((t: any) => t.url.includes("/demo/apply"));
  if (list) await B.closeWindow({ target: list.targetId });
  ok(await until(async () => /"","on"/.test(await cc())), "window closed: the form comes into the page", String(await cc()));
  put({ step: "start", view: "pick", name: "Sam", opened_at: new Date().toISOString() });
  await sleep(1500);
  ok((await form()).n === 0, "at the project list the window is gone");
  await B.closeBrowser();
} finally {
  for (const k of kids) k.kill("SIGKILL");
  await sleep(300); rmSync(HOME, { recursive: true, force: true });
}
console.log(fails ? `${fails} failed` : "all passed");
process.exit(fails ? 1 : 0);
