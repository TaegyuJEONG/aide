//   npx tsx scripts/test-first-job-shell.mts
// The sample walk's page as a person uses it: the form's "Sign in" that is SEEN is pressed with a mouse click, in two
// previews running at once. The clicks are made in a hidden, muted browser with a throwaway profile of its own.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), ".."), root = mkdtempSync(join(tmpdir(), "aide-shell-test-"));
process.env.HOME = root; process.env.AIDE_HOME = join(root, "aide"); process.env.VS_FORM_HEADLESS = "1"; delete process.env.VS_FORM_BROWSER;
const B = await import("../src/first-job-form-browser.js");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (what: string, good: boolean, seen?: unknown) => { console.log(`${good ? "ok  " : "FAIL"} ${what}${good ? "" : ` ${JSON.stringify(seen)}`}`); if (!good) failed++; };

/** A sample preview on a port of its own; it opens no window */
function preview() {
  const p = spawn(process.execPath, ["--import", "tsx", "scripts/preview/run.mts"], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  const url = new Promise<string>((done, fail) => {
    p.stdout.on("data", (b) => { out += b; const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(out); if (m) done(m[0]); });
    p.stderr.on("data", (b) => { out += b; });
    p.on("exit", () => fail(new Error(out)));
  });
  return { p, url };
}
const state = async (url: string) => (await fetch(`${url}state`)).json() as Promise<any>;
async function until<T>(f: () => Promise<T>, ms = 60_000): Promise<T | null> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await f().catch(() => null); if (v) return v; }
  return null;
}

async function walk(url: string, name: string) {
  const { tab } = await B.openTab(`${url}#form`);
  const sid = (await B.frames(tab))[0].sid;
  const front = () => B.call("Target.activateTarget", { targetId: tab.target });
  await B.call("Emulation.setDeviceMetricsOverride", { width: 1430, height: 836, deviceScaleFactor: 1, mobile: false }, sid);
  const js = async (expression: string) => (await B.call("Runtime.evaluate", { expression, returnByValue: true }, sid)).result?.value;
  const click = async (at: { x: number; y: number }) => { await front(); for (const type of ["mousePressed", "mouseReleased"]) await B.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, sid); };
  await front(); // a tab in the back draws nothing
  await until(async () => (await js("document.readyState")) === "complete");
  await sleep(500);
  await click({ x: 600, y: 300 });
  // the short way in sometimes stops at the walk's question about the user's things: answer it there, as a person would
  const button = (re: string) => js(`(() => { const b = [...document.querySelectorAll("button")].find((b) => ${re}.test(b.textContent) && b.getClientRects().length); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const program = await until(async () => {
    if ((await state(url)).job?.phase === "program") return button("/Y Combinator/");
    const on = await button("/Yes, all latest|Go on without them|Skip the rest|Choose a program/");
    if (on) { await click(on); await sleep(800); }
    return null;
  });
  ok(`${name}: the program can be picked`, !!program, (await state(url)).job?.phase);
  if (!program) return;
  await click(program as { x: number; y: number });
  ok(`${name}: the form asks to sign in`, !!(await until(async () => (await state(url)).form?.phase === "signin")));
  // where the button is on the screen, and whether a click there really lands on it
  const seen: any = await until(() => js(`(() => { const f = document.getElementById("agpage"), b = f && f.contentDocument.querySelector("#in button"); if (!b || !b.getClientRects().length) return null;
    const o = f.getBoundingClientRect(), r = b.getBoundingClientRect(), x = o.x + r.x + r.width / 2, y = o.y + r.y + r.height / 2;
    return { x, y, lands: document.elementFromPoint(x, y) === f && f.contentDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b, text: b.textContent, label: getComputedStyle(document.getElementById("yours")).display }; })()`), 15_000);
  ok(`${name}: "Sign in" is on the screen where it is seen`, !!seen?.lands && seen.text === "Sign in", seen);
  ok(`${name}: no window called "Your browser" is up with it`, seen?.label === "none", seen);
  ok(`${name}: the sample holds no email and no password`, (await js(`document.getElementById("agpage").contentDocument.querySelectorAll("#signin input").length`)) === 0);
  if (!seen) return;
  // the real beta: the form is in a window of its own (drawn here from a stand-in state, read before the next poll)
  const real = await js(`(() => { drawForm({ run: 1, name: "Y Combinator", phase: "signin", real: true }); const t = document.getElementById("agent").innerText; drawForm(S.st.form); return t; })()`);
  ok(`${name}: with a real form, the walk's window says where to look`, /Look at Aide's browser window/.test(String(real)) && /Aide's browser/.test(String(real)), real);
  await until(() => js(`!!document.getElementById("agpage")?.contentDocument?.querySelector("#in button")?.getClientRects().length`), 15_000);
  await click(seen);
  ok(`${name}: that click signs in, and Aide goes on`, !!(await until(async () => ["filling", "ask", "ready"].includes((await state(url)).form?.phase))), (await state(url)).form?.phase);
  ok(`${name}: the boxes show in the walk's window`, !!(await until(() => js(`(() => { const d = document.getElementById("agpage").contentDocument; return !!d.getElementById("company").value && d.getElementById("apply").hidden === false; })()`), 20_000)));
}

const runs = [preview(), preview()];
try {
  const urls = await Promise.all(runs.map((r) => r.url));
  await walk(urls[0], "first preview");
  await walk(urls[1], "second preview, both running");
} finally {
  for (const r of runs) r.p.kill("SIGTERM");
  await B.call("Browser.close").catch(() => {});
  await sleep(1500);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
