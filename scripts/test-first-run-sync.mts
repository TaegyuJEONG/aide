// The first run in step with the voice: the whole mandatory part in the preview, in a hidden Chrome, with a voice of normal speed.
//   npx tsx scripts/test-first-run-sync.mts --voice <folder of recordings> [--port 8992] [--answer underline|color] [--shots <folder>]
// It answers at once wherever the user is asked, by real mouse presses, and logs for every line when its screen was there,
// when the voice began and ended, and when the card and the board changed. It fails when one of the rules is broken:
//   1. a line starts only when its screen is there; the light comes with the line and goes out with it (the tour's stops:
//      lit before the line, and the light slides on to the next stop)
//   2. the row on Aide's card, the role cards and the board change within half a second of each other
//   3. no line is cut by the next one, and nobody is asked to talk while Aide speaks
//   4. every spoken line has a recording that sounds
//   5. something changes on screen within half a second of what the user does
//   6. from the fish to the last page: under three minutes
//   7. the words on Aide's card go dark with the voice, and all are dark when it ends
//   8. the Mac's pop-up comes as Aide says to click it, never before Aide's reason
//   9. after the Designer's question (asked by voice, with no answer button anywhere) card, board and voice say the same
//  10. on the last page (continue a project, then a new tab) no line cuts another
//  11. while the form is filled, the number on Aide's card is the number on the form
// It needs the recordings: without --voice it says so and checks nothing. It takes about five minutes: it runs in real time.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url))), args = process.argv.slice(2);
const opt = (f: string, d = "") => (args.includes(f) ? args[args.indexOf(f) + 1] ?? d : d);
const HOW = opt("--answer", "underline"), SHOTS = opt("--shots") && resolve(opt("--shots"));
const CHROME = process.env.AIDE_CHECK_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const NEAR = 500, LONGEST = 180_000;
const TMP = mkdtempSync(join(tmpdir(), "first-run-sync-"));
const kids: ChildProcess[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise<number>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });
let fails = 0;
const ok = (cond: unknown, name: string, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); if (!cond) fails++; };

// What the user can see and hear, written down inside the page every time it changes (about 60 times a second)
const PROBE = `(()=>{const L=window.__tl=[],last={},t0=performance.now();window.__now=()=>Math.round(performance.now()-t0);
const put=(k,v)=>{if(last[k]!==v){last[k]=v;L.push([__now(),k,v])}};window.__put=(k,v)=>L.push([__now(),k,v]);
const look=()=>{try{put('start',document.getElementById('start').hidden?'over':'up');const w=document.getElementById('frame').contentWindow,F=w&&w.__firstrun;
// the voice first: on the last page Command Center is open and the welcome is gone
put('voiced',S.st.voiced&&S.line?S.line:'');
if(window.__au&&last.sound&&last.sound!==S.sounding&&!__au.ended)L.push([__now(),'cut',Math.round((__au.duration-__au.currentTime)*1000)+'|'+last.sound]);put('sound',S.sounding||'');if(S.audio&&S.sounding)window.__au=S.audio;
{const p=[...document.querySelectorAll('#line span')],n=p.reduce((a,e)=>a+e.textContent.length,0);put('dark',S.sounding&&n?String(Math.floor(10*p.reduce((a,e)=>a+(e.className==='on'?e.textContent.length:0),0)/n)):'')}
put('grey',S.sounding?'':String(document.querySelectorAll('#line span:not(.on)').length));
if(!F)return;const d=w.document;
put('place',F.at);put('shown',F.shown||'');put('told',F.told?F.at:'');
put('row',[...document.querySelectorAll('#doing > *')].map(e=>e.textContent).join(' + '));
put('cards',[...document.querySelectorAll('#cards > *')].map(e=>e.querySelector('.lab').firstChild.textContent+' '+e.querySelector('.ri').textContent.split(' \\u00b7 ').pop()).join(', '));
let c=null,f=null;try{c=d.getElementById('f-cc').contentDocument}catch(e){}try{f=d.getElementById('f-form').contentDocument}catch(e){}
const open=!d.getElementById('sheet').hidden,cc=open&&d.getElementById('f-cc').classList.contains('on'),fo=open&&d.getElementById('f-form').classList.contains('on');
put('board',cc&&c&&c.querySelector('#bd-cols')?['run','mine'].map(k=>k+': '+[...c.querySelectorAll('.bd-col.'+k+' .wc')].map(e=>e.dataset.wid.replace('demo-','')).sort().join(' ')).join(', '):'');
const both=[document.getElementById('cards').innerText,cc&&c?[...c.querySelectorAll('.bd-col .wc')].map(e=>e.innerText).join(' '):'',S.sounding||''].join(' ');put('mark',[...new Set((both.match(/underlin|colou?r/ig)||[]).map(x=>x.toLowerCase()))].sort().join(' '));
put('answers',F.at==='build/ask'?[...document.querySelectorAll('#cards button,#btns button'),...(cc&&c?c.querySelectorAll('.wc[data-wid=demo-designer] button'):[])].filter(e=>e.getClientRects().length&&/answer|color|underline|yes|no\b/i.test(e.textContent)).map(e=>e.textContent.trim()).join(', '):'');
put('light',(!d.getElementById('spot').hidden?'page':'')+(fo&&f&&f.querySelector('#rings.on')?'form '+(F.cue||''):'')+(fo&&f&&f.querySelector('#tspot.on')?'tour':''));
put('hint',d.getElementById('ask').hidden?'':'on');put('held',F.held||S.down?'on':'');
put('popup',document.getElementById('veil').hidden?'':document.getElementById('veil').textContent.slice(0,60)+(document.querySelector('.sw[aria-checked=true]')?' on':''));
put('counts',F.at==='apply/fill'||F.at==='apply/filled'?((f&&f.querySelector('#count').textContent.match(/^\\d+ of \\d+/)||[''])[0])+'|'+((document.getElementById('doing').textContent.match(/\\d+ of \\d+/)||[''])[0]):'');put('form',fo&&f?String(f.querySelectorAll('.sig').length)+(f.querySelector('.pop.show')?' pop':'')+' '+f.querySelectorAll('.in.fill').length:'');}catch(e){put('error',String(e).slice(0,120))}};
const go=()=>{look();requestAnimationFrame(go)};go()})()`;
const AT = `(path)=>{let doc=document,ox=0,oy=0,el;const parts=path.split(' >>> '),up=[];for(let i=0;i<parts.length;i++){el=doc&&doc.querySelector(parts[i]);if(!el||!el.getClientRects().length)return null;if(i<parts.length-1){const r=el.getBoundingClientRect();up.push([doc,el,ox,oy]);ox+=r.x;oy+=r.y;doc=el.contentDocument}}
const r=el.getClientRects()[0],X=ox+r.x+r.width/2,Y=oy+r.y+r.height/2,top=doc.elementFromPoint(X-ox,Y-oy);return {X,Y,free:up.every(([d,f,a,b])=>d.elementFromPoint(X-a,Y-b)===f)&&!!top&&(el===top||el.contains(top)),off:!!el.disabled}}`;

type Ev = [number, string, string];
async function main() {
  const voice = resolve(opt("--voice")), port = Number(opt("--port")) || await freePort();
  const pv = spawn(process.execPath, [...process.execArgv, join(ROOT, "scripts/preview/run.mts"), "--port", String(port), "--voice", voice], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: join(TMP, "home") } });
  kids.push(pv);
  let words = ""; for (const s of [pv.stdout!, pv.stderr!]) s.on("data", (d) => { words += d; });
  for (let i = 0; i < 150 && !words.includes("http://"); i++) await sleep(100);
  if (!words.includes("http://")) throw new Error(`the preview did not start: ${words.slice(0, 300)}`);
  const BASE = `http://127.0.0.1:${port}`, cdpPort = await freePort();
  kids.push(spawn(CHROME, ["--headless=new", `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${join(TMP, "chrome")}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--mute-audio", "--window-size=1024,576", "about:blank"], { stdio: "ignore" }));
  let ver: any = null;
  for (let i = 0; i < 100 && !ver; i++) { await sleep(150); try { ver = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(); } catch {} }
  const ws = new WebSocket(ver.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.once("open", r));
  let id = 0; const waits = new Map<number, (v: any) => void>();
  ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.id) { waits.get(m.id)?.(m); waits.delete(m.id); } });
  const send = (method: string, params: any = {}, sessionId?: string) => new Promise<any>((res) => { const i = ++id; waits.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const { result: { targetId } } = await send("Target.createTarget", { url: "about:blank" });
  const { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (m: string, p: any = {}) => send(m, p, sessionId);
  const ev = async (e: string) => (await cdp("Runtime.evaluate", { expression: e, returnByValue: true })).result?.result?.value;
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1024, height: 576, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.enable");
  await cdp("Page.navigate", { url: `${BASE}/` });
  for (let i = 0; i < 60 && !(await ev("!!document.getElementById('go')")); i++) await sleep(100);
  await ev(PROBE);

  const find = (path: string) => ev(`(${AT})(${JSON.stringify(path)})`) as Promise<{ X: number; Y: number; free: boolean; off: boolean } | null>;
  const mouse = (type: string, p: { X: number; Y: number }) => cdp("Input.dispatchMouseEvent", { type, x: p.X, y: p.Y, button: "left", clickCount: 1 });
  /** a real press on what is there and not covered; hold: how long the key is down */
  const covered = new Set<string>();
  async function press(path: string, what: string, hold = 40): Promise<boolean> {
    const p = await find(path);
    if (!p || p.off) return false;
    await sleep(60); // what still moves into place is not pressed yet
    const q = await find(path);
    if (!q || Math.abs(q.X - p.X) + Math.abs(q.Y - p.Y) > 1) return false;
    if (!p.free) { covered.add(what); return false; }
    covered.delete(what);
    await mouse("mouseMoved", p); await ev(`__put('act',${JSON.stringify(hold > 100 ? `${what} (key down)` : what)})`); await mouse("mousePressed", p); await sleep(hold);
    if (hold > 100) await ev(`__put('act',${JSON.stringify(`${what} (key up)`)})`);
    await mouse("mouseReleased", p); return true;
  }
  let shots = 0;
  const shot = async (name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); const r = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(join(SHOTS, `${String(++shots).padStart(2, "0")}-${name.replace(/\//g, "_")}.png`), Buffer.from(r.result.data, "base64")); };

  // ---- the user: does what is asked as soon as it is asked, and speaks as long as the words take
  const FRAME = "#frame >>> ", CAP = `${FRAME}#ask .cap`, SAYS: Record<string, string> = { "name/": "My name is Sam", "see/fish": "A black fish, swimming", "apply/": "What do I have to fill in?", "apply/go": "Let's apply this", "change/": "Make a tool that finds AI-sounding words", "build/ask": HOW === "color" ? "Color them" : "Underline them", "yours/center": "Yes, something of my own" };
  await ev("document.getElementById('snd').textContent.endsWith('off')&&document.getElementById('snd').click()"); // the preview starts silent; this Chrome is muted
  await press("#go", "Start");
  const did = new Set<string>(), t0 = Date.now(), once = async (k: string, f: () => Promise<boolean>) => { if (!did.has(k) && await f()) did.add(k); };
  let place = "", since = Date.now(), stuck = "", offered = "";
  while (place !== "start/pick") {
    const s: any = await (await fetch(`${BASE}/state`)).json(), over = (await ev("(()=>{const F=document.getElementById('frame').contentWindow.__firstrun;return F&&F.over&&!S.sounding?F.at:''})()")) === s.place;
    if (s.place === "build/ask" && s.buttons.length) offered = s.buttons.map((b: any) => b.id).join();
    if (s.place !== place) { place = s.place; since = Date.now(); }
    if (Date.now() - since > 40_000 || Date.now() - t0 > 400_000) { stuck = place; await shot(`stuck-${place}`); break; }
    if (SHOTS && s.place === place && !did.has(`shot ${place}`) && Date.now() - since > 1600) { did.add(`shot ${place}`); await shot(place); }
    if (s.ask) {
      const k = s.ask.what + s.ask.at;
      if (did.has(k)) { await once(`${k} switch`, () => press(".sw.pulse", "the switch")); if (did.has(`${k} switch`) && s.ask.what === "screen") await once(`${k} reopen`, async () => (await ev("(document.querySelector('.dlg .a')||{}).textContent")) === "Quit & Reopen" && press(".dlg .a", "Quit & Reopen")); }
      else await once(k, () => press(".dlg .a", `the Mac's ${s.ask.what} pop-up`));
    }
    const says = SAYS[place];
    // the key alone says the suggested words, so another answer is typed first
    if (place === "build/ask" && over && HOW === "color" && !did.has(place)) await ev("document.getElementById('typed').value='Color them'");
    if (says && over) await once(place, () => press(place === "name/" ? "#key" : CAP, `"${says}"`, 300 + says.length * 60));
    if (place === "yours/ready" && over) await once(place, () => press(`[data-press="card:tour:Designer"]`, "Tour"));
    if (place === "yours/t3" && over) await once(place, () => press(`${FRAME}#f-form >>> [data-fix]`, "Fix"));
    if (place === "yours/t4" && over) await once(place, () => press(`${FRAME}#f-form >>> [data-fixall=make]`, "Fix all"));
    await sleep(50);
  }
  if (!stuck) for (let i = 0; i < 100 && !/Now something of yours/.test(await ev("S.sounding||''")); i++) await sleep(50);
  await sleep(700); await shot("end");
  // ---- the last page: the user lets Aide finish, then answers. Nothing may cut a line there
  const answered = await ev("__now()"), job = async () => (await (await fetch(`${BASE}/state`)).json() as any).job;
  const silence = async (ms = 700) => { for (let quiet = 0, i = 0; quiet < ms && i < 1200; i++) { await sleep(50); quiet = await ev("!S.sounding&&!S.st.speaking") ? quiet + 50 : 0; } };
  const phase = async (...want: string[]) => { for (let i = 0; i < 400; i++) { if (want.includes((await job())?.phase)) return true; await sleep(100); } lost ||= `${want.join(" or ")}, it is at ${JSON.stringify(await job())}`; return false; };
  let lost = "";
  const type = async (t: string) => { await silence(); await ev(`(()=>{const i=document.getElementById('typed');i.value=${JSON.stringify(t)};document.getElementById('words').requestSubmit()})()`); };
  if (!stuck) {
    await type("Let's continue a project."); await phase("which"); await type("Soup Shelf"); await phase("words"); await type("Carry on with that."); await phase("look"); await silence(); await shot("last-look");
    await type("Keep it."); await phase("next"); await type("That's all."); await phase("done"); await silence();
    await type("Make me a tab for my content ideas."); await phase("made", "add"); await phase("add"); await silence(); await shot("last-add"); await type("New idea: five quick soups"); await phase("done"); await silence();
  }
  const tl: Ev[] = JSON.parse(await ev("JSON.stringify(window.__tl)"));
  if (SHOTS) writeFileSync(join(SHOTS, "timeline.txt"), tl.map(([t, k, v]) => `${(t / 1000).toFixed(2).padStart(7)}  ${k.padEnd(7)} ${v}`).join("\n"));

  // ---------- the log: one row for each place, with its line
  const value = (k: string, t: number) => { let v = ""; for (const e of tl) { if (e[0] > t) break; if (e[1] === k) v = e[2]; } return v; };
  const places = tl.filter((e) => e[1] === "place" && e[2]).map((e, i, a) => ({ key: e[2], at: e[0], end: a[i + 1]?.[0] ?? tl.at(-1)![0] + 1 }));
  const sounds: { line: string; on: number; off: number }[] = [];
  for (const [t, k, v] of tl) if (k === "sound") { const s = sounds.at(-1); if (s && !s.off) s.off = t; if (v) sounds.push({ line: v, on: t, off: 0 }); }
  const sec = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? "     -" : (n / 1000).toFixed(2).padStart(6));
  const worst = { early: 0, lightOn: 0, lightOff: 0, change: 0, act: 0 }, broken: string[] = [];
  console.log("\n place          screen   voice    ends  | after the voice began: light, card, roles, board | line   (seconds)");
  // these lights stay on purpose until the user has pressed what they show
  const STAYS = new Set(["yours/ready", "yours/t3", "yours/t4"]);
  const LIT = new Set(["project/memory", "change/two", "build/", "build/ask", "build/both", "yours/ready", "yours/t1", "yours/t2", "yours/t3", "yours/t4", "yours/center"]);
  // the tour's stops go the live tour's way: the part is lit before the line, and the light stays on to the next stop
  const TOUR = new Set(["yours/t1", "yours/t2", "yours/t3", "yours/t4"]);
  for (const p of places) {
    const shown = tl.find((e) => e[1] === "shown" && e[2] === p.key)?.[0], s = sounds.find((x) => x.on >= p.at && x.on < p.end);
    const first = (k: string, any = false) => tl.find((e) => e[1] === k && e[0] >= p.at && e[0] < p.end && (any || e[2]))?.[0];
    const row = first("row"), lit = first("light"), light = lit ?? (TOUR.has(p.key) && value("light", p.at) ? p.at : undefined), was = (k: string) => value(k, p.at - 1), changed = (k: string) => tl.find((e) => e[1] === k && e[0] >= p.at && e[0] < p.end && e[2] !== was(k))?.[0];
    // Command Center coming into view is no change of the board: only its cards count
    const cards = changed("cards"), before = tl.filter((e) => e[1] === "board" && e[0] < p.at && e[2]).at(-1)?.[2] ?? "", board = tl.find((e) => e[1] === "board" && e[0] >= p.at && e[0] < p.end && e[2] && /: \w/.test(e[2]) && e[2] !== before)?.[0];
    const rel = (t?: number) => (t === undefined ? "     -" : sec(t - (s?.on ?? p.at)));
    console.log(` ${p.key.padEnd(14)} ${sec(shown)}  ${sec(s?.on)}  ${sec(s?.off)}  | ${rel(light)} ${rel(row)} ${rel(cards)} ${rel(board)} | ${(s?.line ?? "").slice(0, 60)}`);
    if (p.key === "start/job" || p.key === "start/end") continue; // the last page has rules of its own (10)
    // 1. the screen first, then the line, and the light with it
    if (s && p.key !== "voice/") { if (shown === undefined || s.on < shown) broken.push(`1 ${p.key}: the line began ${shown === undefined ? "and its screen was never ready" : `${shown - s.on} ms before its screen`}`); worst.early = Math.max(worst.early, (shown ?? 0) - s.on); }
    if (s && light !== undefined && light < s.on - 20 && !TOUR.has(p.key)) broken.push(`1 ${p.key}: the light came ${s.on - light} ms before the line`);
    if (s && LIT.has(p.key)) { const late = light === undefined ? Infinity : light - s.on; worst.lightOn = Math.max(worst.lightOn, late); if (late > NEAR) broken.push(`1 ${p.key}: the light came ${late} ms after the line`); }
    if (s?.off && light !== undefined && !STAYS.has(p.key) && !TOUR.has(p.key)) { const out = tl.find((e) => e[1] === "light" && e[0] >= s.off - 1500 && !e[2])?.[0], late = value("light", s.off) ? (out ?? Infinity) - s.off : 0; worst.lightOff = Math.max(worst.lightOff, late); if (late > NEAR) broken.push(`1 ${p.key}: the light stayed ${late} ms after the line`); }
    // 2. card, roles and board together
    const together = [row, cards, board].filter((t): t is number => t !== undefined);
    if ((cards !== undefined || board !== undefined) && together.length > 1) { const gap = Math.max(...together) - Math.min(...together); worst.change = Math.max(worst.change, gap); if (gap > NEAR) broken.push(`2 ${p.key}: card, roles and board changed ${gap} ms apart`); }
  }
  // 2. after the user's answer a card that has moved to its column stays there
  const boards = tl.filter((e) => e[1] === "board" && /: \w/.test(e[2]) && e[0] >= (places.find((p) => p.key === "build/chose")?.at ?? 0)).map((e) => e[2]);
  boards.forEach((b, i) => { if (i && b !== boards[i - 1] && boards.slice(0, i - 1).includes(b)) broken.push(`2 the board went back to "${b}"`); });
  // 3. no line is cut, none asks for words while Aide speaks
  for (const e of tl) if (e[1] === "cut") broken.push(`${e[0] > answered ? 10 : 3} cut ${e[2].split("|")[0]} ms before its end: ${e[2].split("|")[1].slice(0, 50)}`);
  for (const e of tl) if (e[1] === "hint" && e[2] && value("sound", e[0])) broken.push(`3 the key is asked for while Aide speaks (${value("place", e[0])})`);
  // 4. every line sounds
  const voiced = tl.filter((e) => e[1] === "voiced" && e[2]);
  const mute = voiced.filter((e) => !sounds.some((s) => s.line === e[2] && s.on >= e[0] - 50 && s.on - e[0] < 1500)).map((e) => e[2]);
  for (const l of mute) broken.push(`4 no sound for: ${l.slice(0, 90)}`);
  // 7. the words follow the voice
  let grey = 0;
  for (const x of sounds.filter((x) => x.off)) {
    // the next line may take the card in the same moment: then all of this one's words had to be dark just before
    const next = Number(value("dark", x.off - 1) || 0) === 10 ? tl.find((e) => e[1] === "voiced" && e[2] && e[2] !== x.line && e[0] >= x.off - 20)?.[0] ?? Infinity : Infinity;
    const late = Math.min(next, tl.find((e) => e[1] === "grey" && e[2] === "0" && e[0] >= x.off - 20)?.[0] ?? Infinity), most = Number(value("dark", x.on + (x.off - x.on) * 0.75) || 0);
    grey = Math.max(grey, late - x.off);
    if (late - x.off > 150) broken.push(`7 words still grey ${late - x.off} ms after: ${x.line.slice(0, 50)}`);
    if (most < 5) broken.push(`7 only ${most * 10}% of the words dark near the end of: ${x.line.slice(0, 50)}`);
  }
  // 8. the pop-ups, at the word that names their button
  let pop = 0;
  for (const [key, words] of [["voice/mic", "Click Allow"], ["voice/speech", "Click Allow"], ["see/ax", "Click Open"], ["see/scr", "Click Open"]]) {
    const p = places.find((x) => x.key === key), x = p && sounds.find((y) => y.on >= p.at && y.on < p.end), up = p && tl.find((e) => e[1] === "popup" && e[2] && e[0] >= p.at && e[0] < p.end)?.[0];
    if (!x || !up) { broken.push(`8 ${key}: ${x ? "no pop-up came" : "its line was not said"}`); continue; }
    const word = x.on + (x.line.indexOf(words) / x.line.length) * ((x.off || x.on + 6000) - x.on); // read by letters: right to about half a second
    pop = Math.max(pop, Math.abs(up - word)); if (Math.abs(up - word) > 900) broken.push(`8 ${key}: the pop-up came ${Math.round(up - word)} ms from its words`);
  }
  // 9. one answer, everywhere the same, and no button for it
  const chosen = places.find((p) => p.key === "build/chose")?.at ?? 0, wrong = HOW === "color" ? /underlin/ : /colou?r/;
  for (const e of tl) if (e[1] === "mark" && chosen && e[0] > chosen + NEAR && e[0] < (places.find((p) => p.key === "start/pick")?.at ?? 0) && wrong.test(e[2])) broken.push(`9 at ${value("place", e[0])} something still says "${e[2]}"`);
  for (const e of tl) if (e[1] === "answers" && e[2]) broken.push(`9 a button for the answer: ${e[2]}`);
  if (offered) broken.push(`9 /state offers ${offered} at build/ask`);
  // 11. one number: how long card and form say something else, and what the last one is
  const counts = tl.filter((e) => e[1] === "counts" && /\|./.test(e[2])); let apart = 0;
  counts.forEach((e, i) => { const [a, b] = e[2].split("|"); if (a !== b) { const same = counts.slice(i).find((x) => x[2].split("|")[0] === x[2].split("|")[1])?.[0] ?? Infinity; apart = Math.max(apart, same - e[0]); } });
  const last = counts.filter((e) => e[2]).at(-1)?.[2] ?? "", over = counts.some((e) => parseInt(e[2].split("|")[1]) > 11);
  if (apart > NEAR || last !== "11 of 12|11 of 12" || over) broken.push(`11 card and form: ${apart} ms apart, at the end "${last}"`);
  // 10. the jobs on the last page were really heard
  const jobLines = sounds.filter((x) => x.on > answered).length;
  if (!stuck && jobLines < 8) broken.push(`10 only ${jobLines} lines sounded in the two jobs`);
  // 5. what the user does shows at once
  const SHOWS = new Set(["start", "place", "row", "cards", "board", "light", "hint", "held", "popup", "form", "voiced"]);
  console.log("\n what the user did, and how long until something changed on screen");
  for (const a of tl.filter((e) => e[1] === "act")) {
    const next = tl.find((e) => e[0] >= a[0] && SHOWS.has(e[1])), ms = next ? next[0] - a[0] : Infinity;
    worst.act = Math.max(worst.act, ms); console.log(` ${String(ms).padStart(5)} ms  ${a[2]}  -> ${next?.[1] ?? "nothing"}`);
    if (ms > NEAR) broken.push(`5 ${a[2]}: nothing changed for ${ms} ms`);
  }
  // 6. how long it takes
  const fish = sounds.find((s) => s.line.startsWith("I'm back"))?.on ?? 0, end = sounds.find((s) => s.line.startsWith("Now something of yours"))?.on ?? 0;
  const quiet = sounds.reduce((n, s, i) => (i && s.on > fish && s.on <= end ? n + s.on - (sounds[i - 1].off || s.on) : n), 0);
  console.log("");
  const rule = (n: number) => broken.filter((b) => b.startsWith(`${n} `));
  ok(!stuck, "the mandatory part runs from Start to the last page", stuck && `stopped at ${stuck}${covered.size ? `, covered: ${[...covered].join(", ")}` : ""}`);
  ok(!rule(1).length, "1. each line starts when its screen is there, and the light goes with it", rule(1).join("; ") || `light on after at most ${worst.lightOn} ms, off after at most ${worst.lightOff} ms`);
  ok(!rule(2).length, "2. Aide's card, the role cards and the board change together", rule(2).join("; ") || `at most ${worst.change} ms apart`);
  ok(!rule(3).length, "3. no line is cut, and nobody is asked to talk while Aide speaks", rule(3).join("; ") || `${sounds.length} lines, each played to its end`);
  ok(voiced.length >= 28 && !mute.length, "4. every line has sound", rule(4).join("; ") || `${voiced.length} lines`);
  ok(!rule(5).length, "5. what the user does shows at once", rule(5).join("; ") || `at most ${worst.act} ms`);
  ok(fish && end && end - fish <= LONGEST, "6. from the fish to the last page in under three minutes", `${sec(end - fish).trim()} s, ${sec(quiet).trim()} s of it without a voice`);
  ok(!rule(7).length, "7. the words on the card go dark with the voice", rule(7).join("; ") || `all dark at most ${Math.max(0, grey)} ms after the sound`);
  ok(!rule(8).length, "8. each pop-up comes at the words that name its button", rule(8).join("; ") || `at most ${Math.round(pop)} ms from them`);
  ok(!rule(9).length, `9. after "${SAYS["build/ask"]}" card, board and voice agree, and no button asks for it`, [...new Set(rule(9))].join("; "));
  ok(!rule(10).length && !lost && !stuck, "10. the last page's lines are not cut", rule(10).join("; ") || (lost ? `never came to ${lost}` : `${jobLines} lines`));
  ok(counts.length > 9 && !rule(11).length, "11. the card and the form show the same number of filled boxes", rule(11).join("; ") || `at most ${apart} ms apart, ${last.split("|")[0]} at the end`);
  ok(!tl.some((e) => e[1] === "error"), "the page never failed under the test", tl.find((e) => e[1] === "error")?.[2] ?? "");
  ws.close();
}

const stop = () => { for (const k of kids) try { k.kill("SIGTERM"); } catch {} };
if (!opt("--voice") || !readdirSync(resolve(opt("--voice"))).some((f) => f.endsWith(".wav"))) {
  console.log("NOT RUN: this test listens to Aide's recordings. Give it their folder: --voice <folder>. Nothing was checked.");
  rmSync(TMP, { recursive: true, force: true }); process.exit(2);
}
main().catch((e) => { console.error(e); fails++; }).finally(async () => {
  stop(); await sleep(1500);
  try { rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED"); process.exit(fails ? 1 : 0);
});
