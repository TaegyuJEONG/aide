// The preview at 1024x576 with real key presses, in a hidden, muted Chrome:
//   npx tsx scripts/test-first-run-keys.mts [--voice <folder of recordings>] [--shots <folder>]
//   - the right Command key talks wherever the focus is, also in Command Center after the welcome; Space too, but not in a text box
//   - after "Don't Allow" for the microphone nothing asks to hold a key
//   - the key hint and "Skip for now" lie over nothing; the long dash is circled when Aide points at the answer
// The walk as it is now: the form fills by itself after "Let's apply this" (no second ask), and change/ goes to the two
// agents and on to "Fix all": no build or tour steps lie between.
import { spawn } from "node:child_process"; import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"; import { createServer } from "node:net"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { dirname, resolve } from "node:path"; import { fileURLToPath } from "node:url"; import WebSocket from "ws";
const arg = (f: string) => { const i = process.argv.indexOf(f); return i > 0 ? resolve(process.argv[i + 1]) : ""; }, VOICE = arg("--voice"), OUT = arg("--shots");
process.chdir(dirname(dirname(fileURLToPath(import.meta.url))));
const free = () => new Promise<number>((d) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => d(p)); }); });
if (OUT) mkdirSync(OUT, { recursive: true });
const PORT = await free(), CP = await free(), B = `http://127.0.0.1:${PORT}`, T = mkdtempSync(join(tmpdir(), "w4-")), sl = (n: number) => new Promise((r) => setTimeout(r, n));
const pv = spawn(process.execPath, [...process.execArgv, "scripts/preview/run.mts", "--port", String(PORT), ...(VOICE ? ["--voice", VOICE] : [])], { stdio: "ignore", env: { ...process.env, HOME: T } });
const ch = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", `--remote-debugging-port=${CP}`, `--user-data-dir=${T}/c`, "--no-first-run", "--use-mock-keychain", "--mute-audio", "about:blank"], { stdio: "ignore" });
let bad = 0; const ok = (c: unknown, n: string, x: any = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${x !== "" ? `  (${typeof x === "string" ? x : JSON.stringify(x)})` : ""}`); if (!c) bad++; };
let ver: any; for (let i = 0; i < 80 && !ver; i++) { await sl(200); try { ver = await (await fetch(`http://127.0.0.1:${CP}/json/version`)).json(); await fetch(B + "/state"); } catch { ver = null; } }
const ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => ws.once("open", r)); let id = 0; const w = new Map<number, any>(); ws.on("message", (m: any) => { const j = JSON.parse(String(m)); w.get(j.id)?.(j); });
const send = (method: string, params: any = {}, sessionId?: string) => new Promise<any>((r) => { w.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const { result: { targetId } } = await send("Target.createTarget", { url: "about:blank" }), { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
const cdp = (m: string, p: any = {}) => send(m, p, sessionId), ev = async (e: string) => { const r = (await cdp("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result; return r.exceptionDetails ? "ERR " + r.exceptionDetails.exception?.description : r.result.value; };
await cdp("Emulation.setDeviceMetricsOverride", { width: 1024, height: 576, deviceScaleFactor: 1, mobile: false }); await cdp("Page.enable"); await cdp("Page.navigate", { url: B + "/" }); await sl(1500);
const shot = async (n: string) => { if (!OUT) return; const r = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(`${OUT}/${n}.png`, Buffer.from(r.result.data, "base64")); };
const st = async () => (await fetch(B + "/state")).json() as any, post = (p: string, b: any) => fetch(B + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const till = async (f: () => Promise<any>, ms = 30000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (await f()) return true; await sl(80); } return false; };
const D = "document.getElementById('frame').contentDocument", at = (e: string) => ev(`(()=>{let x=0,y=0,d=document,el;for(const s of ${JSON.stringify(e.split(" >>> "))}){el=d.querySelector(s);if(!el)return null;const r=el.getBoundingClientRect();if(!r.width)return null;x+=r.x;y+=r.y;d=el.contentDocument;if(!d)return [x+r.width/2,y+r.height/2]}return [x+60,y+60]})()`);
const click = async (e: string) => { let p: any = null; await till(async () => (p = await at(e)), 10000); if (!p) return console.log("no " + e); for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: p[0], y: p[1], button: "left", clickCount: 1 }); };
const key = async (code: string, ms = 500) => { const k: any = code === "Space" ? { key: " ", code, windowsVirtualKeyCode: 32 } : { key: "Meta", code: "MetaRight", windowsVirtualKeyCode: 93, location: 2, modifiers: 4 }; await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...k }); await sl(ms); const held = (await st()).listening; await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...k, modifiers: 0 }); await sl(1400); /* the preview shows the line in the box for a moment, then sends it */ return held; };
const quiet = async (p: string, ms = 40000) => till(async () => { const s = await st(); return s.place === p && await ev(`(()=>{const F=document.getElementById('frame').contentWindow.__firstrun;return !!F&&F.at==='${p}'&&!!F.over&&!S.sounding})()`); }, ms);
// at this width what is typed goes in the box on Aide's card ("Write to Aide"), as the welcome page says
const typeIn = async (t: string) => { await click("#write"); await cdp("Input.insertText", { text: t }); await click("#wsend"); };
const jump = async (step: string, view = "") => post("/api/firstrun", { step, view });
const OVER = `(()=>{const d=${D},k=d.getElementById('dock').getBoundingClientRect(),s=d.getElementById('sheet').getBoundingClientRect(),a=d.getElementById('ask').getBoundingClientRect(),h=d.getElementById('help').getBoundingClientRect();return {dock:Math.round(k.top)+'-'+Math.round(k.bottom),page:Math.round(s.bottom),window:d.documentElement.clientHeight,clear:k.top>=s.bottom-1&&(a.width===0||a.top>=k.top)&&(h.width===0||h.top>=k.top)&&(!a.width||!h.width||a.right<=h.left||a.bottom<=h.top),skip:h.width>0,key:a.width>0,fits:d.getElementById('dock').scrollWidth<=d.documentElement.clientWidth}})()`;
const MISS = `(()=>{const w=document.getElementById('frame').contentWindow;if(w.__f)return;w.__f=w.fetch;w.fetch=async(...a)=>{const r=await w.__f.apply(w,a);if(!String(a[0]).endsWith('/api/firstrun')||a[1])return r;const j=await r.json();j.missed=true;return new w.Response(JSON.stringify(j),{headers:{'Content-Type':'application/json'}})}})()`;
await ev("document.getElementById('snd').textContent.endsWith('off')&&document.getElementById('snd').click()"); await click("#frame >>> #open"); await sl(2500); await shot("23-opening");
{ // ---- 12: the microphone is refused
  await till(async () => (await st()).ask?.what === "microphone"); await click(".dlg .bb button:first-child"); await till(async () => (await st()).place === "voice/micno"); await sl(1500); await shot("12-refused");
  const heard: string[] = []; const see = async (p: string, n: string) => { ok(await quiet(p), `12 ${p}: Aide asks`, (await st()).line); heard.push(`${(await st()).line} | ${await ev(D + ".body.innerText.replace(/\\\\s+/g,' ')")} | ${(await st()).activity.map((a: any) => a.title).join()} ${(await st()).why}`); await sl(500); await shot("12-" + n); };
  await see("name/", "name"); await typeIn("Sam"); await sl(400); ok((await st()).place === "name/hi", "12 a typed name is taken", (await st()).line); await till(async () => /^Hi/.test((await st()).line), 5000); ok((await st()).line === "Hi Sam. I'll remember that.", "12 ... and Aide does not say it heard it", (await st()).line);
  if (VOICE) ok((await st()).clip, "12 the line for a user who types has a recording");
  await post("/act", { allow: "screen" }); await till(async () => /^see\//.test((await st()).place)); await jump("see", "fish"); await see("see/fish", "fish"); await typeIn("a black fish"); await till(async () => (await st()).place === "see/sodo"); heard.push((await st()).line);
  await jump("apply", ""); await see("apply/", "apply"); await jump("change", ""); await see("change/", "change"); await jump("yours", "center"); await see("yours/center", "center"); await jump("start", "pick"); await see("start/pick", "last");
  const wrong = heard.filter((h) => /hold the|hold it|\bkey\b/i.test(h.replace(/API key/g, ""))); ok(!wrong.length, "12 after \"Don't Allow\" nothing asks to hold a key", wrong.map((x) => x.slice(0, 300)));
  await post("/act", { reset: 1 }); await sl(1500); await ev("(()=>{const f=document.getElementById('frame');const s=f.dataset.src;delete f.dataset.src})()"); await sl(2500);
}
// ---- 3, 4, 20
await post("/act", { allow: "microphone" }); await post("/act", { allow: "speech" }); await post("/act", { allow: "screen" });
await jump("name", ""); await quiet("name/"); await shot("23-name");
ok(await key("MetaRight"), "3 name: the right Command key, focus in the shell"); ok((await st()).place === "name/hi", "3 ... is heard", (await st()).heard);
// the two switches: no empty window while Aide says why, and the card names only what happens now
await jump("see", ""); await till(async () => /Asking to see your screen/.test(await ev("document.getElementById('doing').innerText"))); await sl(300); await shot("i-see");
const TWO = `(()=>{const e=${D}.querySelector('#two:not([hidden])');return e?e.innerText.replace(/\\s+/g,' '):''})()`;
let two: any = await ev(TWO), row = await ev("document.getElementById('doing').innerText"); ok(/Switch 1 of 2/.test(two) && /Asking to see your screen/.test(row), "i see/: the window says what Aide asks for", [two, row]);
await till(async () => (await st()).place === "see/ax"); await sl(900); two = await ev(TWO); await shot("i-ax"); ok(/Accessibility/.test(two) && /Open System Settings/.test(two), "i see/ax: one switch and its one button, before the Mac's window comes", two);
await post("/act", { allow: "accessibility" }); await jump("see", "fish"); await quiet("see/fish"); await sl(400); await ev(MISS); await sl(500); await shot("20-fish"); let o: any = await ev(OVER); ok(o.clear && o.fits && o.skip && o.key, "20 see/fish: key hint and Skip beside the page, over nothing", o);
await click("#frame"); ok(await key("MetaRight"), "3 fish: the right Command key, focus in the page"); ok((await st()).place === "see/sodo" || (await st()).heard !== "", "3 ... is heard", (await st()).heard);
await jump("apply", ""); await quiet("apply/"); await sl(1200); await shot("20-apply"); o = await ev(OVER); ok(o.clear && o.fits && o.skip, "20 apply/: over nothing", o);
await jump("change", ""); await till(async () => (await st()).place === "change/"); const RING = `(()=>{const f=${D}.getElementById('f-form').contentDocument,F=document.getElementById('frame').contentWindow.__firstrun;return [!!f.querySelector('#dash.ring'),document.querySelectorAll('#line .on').length,!!F.told]})()`;
let ring: any, before = 0; await till(async () => { ring = await ev(RING); if (!ring[0] && ring[2]) before = ring[1]; return ring[0]; }); const words = await ev("[...document.querySelectorAll('#line .on')].map(e=>e.textContent).join('')"); ok(ring[0] && /look at this answer/.test(words), "21 the dash is circled as Aide points at the answer", "said by then: " + words.slice(-40)); await shot("21-dash");
await quiet("change/"); await sl(600); await shot("20-change"); o = await ev(OVER); ok(o.clear && o.fits, "20 change/: over nothing", o);
await click("#frame >>> #f-form"); ok(await key("Space"), "4 Space with the focus in the form"); ok(/^(change\/two|yours\/)/.test((await st()).place), "4 ... is heard", (await st()).place);
await jump("change", ""); await quiet("change/");
await typeIn("Make a tool that finds AI-sounding words."); await quiet("yours/t4", 60000); await sl(600); await shot("20-t4"); o = await ev(OVER); ok(o.clear && o.fits, "20 yours/t4: over nothing", o);
ok(await key("Space"), "4 Space right after a typed answer, focus nowhere");
await till(async () => (await st()).place === "start/pick" || (await st()).place === "yours/t4"); await jump("start", "pick"); await quiet("start/pick", 60000); await sl(700); await shot("20-pick");
ok(await key("MetaRight"), "3 at the three starts the right Command key talks");
await post("/act", { reset: 1 }); await sl(1500); await jump("start", "pick"); await quiet("start/pick", 60000);
await sl(800); await click("#write"); await cdp("Input.insertText", { text: "Continue a project" }); ok(!(await key("Space")), "4 Space in a text box is a space, not the talk key"); await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }); await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
await till(async () => (await st()).job?.phase === "which"); await sl(2500); ok(await key("Space"), "4 Space after a typed answer on the last page"); await sl(500); ok(await key("MetaRight"), "3 in Command Center, during the job"); await shot("3-job"); console.log("job", (await st()).job, (await st()).heard);
await post("/api/firstrun", { job: { do: "finish" } }); await post("/api/firstrun", { step: "done" }); await till(async () => (await st()).place === "done"); await sl(2500); await click("#frame"); await sl(300); ok(await key("MetaRight"), "3 in Command Center after the welcome"); ok(await key("Space"), "4 Space there too"); await shot("3-after");
console.log(bad ? `${bad} FAILED` : "ALL PASSED"); ws.close(); pv.kill(); ch.kill(); await sl(1200); rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); process.exit(bad ? 1 : 0);
