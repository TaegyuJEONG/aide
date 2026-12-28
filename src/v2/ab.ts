// Aide's hands in the user's Chrome: agent-browser (CDP) pinned to ONE tab (session "aide", --auto-connect --pin-tab).
// Measured (internal eval): 7–70 ms per action, real (trusted) clicks, no
// mouse, never follows the tab the user switches to; a gone tab fails with tab_gone instead of acting elsewhere.
// Binding to an existing tab opens nothing. Only the very first creation of the session opens a fresh tab
// (agent-browser's rule), after that the binding is remembered across restarts.
import { L } from "../lang.mjs";
import { execFile, spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// @ts-ignore: a plain .mjs (cdpmux.mjs imports it too)
import { GUARD_V } from "./sendguard.mjs";
import { launchDedicatedChrome, rehideDedicatedChrome } from "../dedicated.js";

// the repo's own copy, wherever Aide runs from (a session folder is not the repo)
const BIN = process.env.AIDE_AB_BIN ?? new URL("../../node_modules/.bin/agent-browser", import.meta.url).pathname;
// AIDE_AB_CDP=9444: Aide's own Chrome instead of the user's (same switch as bin/ab), pinned to one tab per session.
const CDP = process.env.AIDE_AB_CDP ?? "";
const SESSION = process.env.AIDE_AB_SESSION ?? "aide";
// The user's Chrome (2026-12-02): Chrome asks "Allow remote debugging?" for EVERY new connection, and --auto-connect gives up
// after about 2 s, before the user can press Allow (three prompts for nothing). So the session connects once, straight to
// the address Chrome writes in DevToolsActivePort, with no idle shutdown (agent-browser's default is 1 h), and every later
// command runs on that one connection with no connection flag (measured: 14 ms, no prompt). One Allow per Aide/Chrome start.
const BASE = ["--session", SESSION, ...(CDP ? ["--cdp", CDP] : []), "--pin-tab"];

const SEND = /^\s*(apply|submit|send|confirm|finish|envoyer|postuler|absenden|bewerben)\b|submit application|send application|confirm\s*(&|and)\s*apply/i;

const run = (args: string[], timeoutMs: number) => new Promise<{ code: number; out: string }>((res) => execFile(BIN, args, { timeout: timeoutMs, maxBuffer: 8 << 20 }, (err, stdout, stderr) =>
  res({ code: err ? ((err as any).code ?? 1) : 0, out: (String(stdout) + String(stderr)).replace(/⚠ Chrome [^\n]*\n/g, "") })));

/** The hand's session daemon is running (it holds the one connection to the user's Chrome). */
function alive(): boolean {
  try { process.kill(Number(readFileSync(join(homedir(), ".agent-browser", `${SESSION}.pid`), "utf8").trim()), 0); return true; } catch { return false; }
}
/** ws:// address of the user's running Chrome, from the file Chrome writes when remote debugging is on. */
function userChromeWs(): string | null {
  try {
    const [port, path] = readFileSync(join(homedir(), "Library/Application Support/Google/Chrome/DevToolsActivePort"), "utf8").split("\n");
    return port && path ? `ws://127.0.0.1:${port.trim()}${path.trim()}` : null;
  } catch { return null; }
}
let connecting: Promise<string | null> | null = null;
/** null when connected; otherwise why not. Never lets a command run unconnected (it would launch a browser of its own). */
export function ensureUserChrome(): Promise<string | null> {
  if (CDP || alive()) return Promise.resolve(null);
  if (!userChromeAllowed()) return Promise.resolve(NOT_THE_USERS);
  return connecting ??= (async () => {
    const ws = userChromeWs();
    if (!ws) return L("크롬의 원격 디버깅이 꺼져 있어요 (chrome://inspect/#remote-debugging)", "Remote debugging is off in Chrome (chrome://inspect/#remote-debugging)");
    const r = await run(["--session", SESSION, "--idle-timeout", "0", "connect", ws], 120_000);
    return r.code === 0 && alive() ? null : L(`크롬에 연결하지 못했어요: ${r.out.trim().slice(0, 160)}`, `Could not connect to Chrome: ${r.out.trim().slice(0, 160)}`);
  })().finally(() => { connecting = null; });
}

export async function ab(args: string[], timeoutMs = 60_000): Promise<{ code: number; out: string; ms: number }> {
  const t0 = Date.now();
  const why = await ensureUserChrome();
  if (why) return { code: 1, out: why, ms: Date.now() - t0 };
  const r = await run([...BASE, ...args], timeoutMs);
  return { ...r, ms: Date.now() - t0 };
}

/** Bind the session to the open tab showing this URL (the tab the user is looking at). No new tab. */
export async function bind(url: string): Promise<{ ok: boolean; why?: string }> {
  const want = url.split("#")[0];
  const { out } = await ab(["tab", "list"]);
  const lines = out.split("\n").filter((l) => /\[t\d+\]/.test(l));
  const hit = lines.find((l) => l.trimEnd().endsWith(want)) ?? lines.find((l) => l.includes(want.split("?")[0]));
  if (!hit) return { ok: false, why: L("그 탭을 찾지 못했어요", "Could not find that tab") };
  const ref = hit.match(/\[(t\d+)\]/)![1];
  await rest(); // the tab the hand leaves goes back to Chrome's normal background throttling
  const r = await ab(["tab", ref]);
  if (r.code !== 0) return { ok: false, why: r.out.trim().slice(0, 160) };
  await live();
  return { ok: true };
}

// A tab behind another gets no animation frames from Chrome (measured 2026-12-03 in Aide's Chrome: hidden, no frame in
// 3 s), so dropdowns and steps that render on a frame never open and the Writer seems to stop when the user looks away.
// "tab keep live" makes the bound tab run at full speed and report visible + focused. It costs CPU: only while bound.
/** Keep the bound tab running at full speed while it is behind other tabs. */
export async function live(): Promise<void> { await ab(["tab", "keep", "live"], 15_000).catch(() => {}); }
/** The bound tab back to Chrome's default (the Writer is done with it). A gone tab is fine. */
export async function rest(): Promise<void> { await ab(["tab", "keep", "throttled"], 15_000).catch(() => {}); }

export type Way = { n: number; kind: string; label: string; to: string; newTab: boolean };
/** What the bound tab shows right now, read in code so the worker's first calls are not spent looking around: the form
 *  fields (bin/fields.js) and the way into the application (bin/enter.js; each one is marked data-aide-enter="N").
 *  2026-11-25: on four real runs the worker made 5-6 calls (about 10 s) before its first click on "Apply". Two evals here. */
export async function pageNow(): Promise<{ fields: string; ways: Way[] }> { return pageNowWith((a) => ab(a)); }
async function pageNowWith(ab: (a: string[]) => Promise<{ code: number; out: string }>): Promise<{ fields: string; ways: Way[] }> {
  const js = (f: string) => readFileSync(new URL(`./bin/${f}`, import.meta.url), "utf8");
  const parse = (out: string, times: number) => { let v: any = out.trim(); for (let i = 0; i < times && typeof v === "string"; i++) { try { v = JSON.parse(v); } catch { break; } } return v; };
  const f = await ab(["eval", js("fields.js")]);
  const e = await ab(["eval", js("enter.js")]);
  const fields = f.code === 0 ? parse(f.out, 1) : "";
  const ways = e.code === 0 ? parse(e.out, 2) : [];
  return { fields: typeof fields === "string" ? fields.trim() : "", ways: Array.isArray(ways) ? ways : [] };
}

/** Click, but never the button that sends the application once the form holds values (the user presses it). */
export async function click(ref: string): Promise<{ ok: boolean; refused?: string; out: string }> {
  const label = (await ab(["get", "text", ref])).out.trim();
  if (SEND.test(label)) {
    const n = Number((await ab(["eval", "[...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]),textarea')].filter(e=>e.value.trim()).length"])).out.replace(/\D/g, "") || 0);
    if (n > 0) return { ok: false, refused: label, out: `refused: ${label}` };
  }
  const r = await ab(["click", ref]);
  return { ok: r.code === 0, out: r.out };
}

// One-shot dropdown: open it (real click), find the option in the DOM, click it (real click). If the list is long or
// searchable and the option is not there yet, type the value into the focused search box and look again.
// ~4 CDP calls, no model call in between (2026-11-24: three model rounds per dropdown made HiBob slow).
const PICK_JS = (want: string) => `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  document.querySelectorAll('[data-aide-pick]').forEach((e) => e.removeAttribute('data-aide-pick'));
  const w = clean(${JSON.stringify(want)});
  let opts = [...document.querySelectorAll('[role=option], [role=listbox] li, [role=menuitemradio], .cdk-overlay-pane li, .cdk-overlay-pane [role=menuitem]')].filter(vis);
  if (!opts.length) opts = [...document.querySelectorAll('[class*=option]:not(:has([class*=option])), [class*=menu] li, ul[class*=result] li, [class*=dropdown] li')].filter(vis);
  const score = (t) => t === w ? 4 : t.startsWith(w) ? 3 : (t.split(/[^a-z0-9à-ÿ]+/).includes(w) ? 2.5 : t.includes(w) ? 2 : 0);
  let best = null, bs = 0; for (const o of opts) { const s = score(clean(o.innerText)); if (s > bs) { best = o; bs = s; } }
  if (!best) return JSON.stringify({ n: opts.length, sample: opts.slice(0, 10).map((o) => o.innerText.trim().slice(0, 40)) });
  best.setAttribute('data-aide-pick', '1'); return JSON.stringify({ n: opts.length, picked: best.innerText.trim().slice(0, 60) });
})()`;
export async function choose(ref: string, value: string): Promise<{ ok: boolean; out: string }> {
  const pick = async () => { const r = await ab(["eval", PICK_JS(value)]); let j: any = {}; try { j = JSON.parse(JSON.parse(r.out.trim())); } catch { try { j = JSON.parse(r.out.trim()); } catch {} } return j; };
  await ab(["click", ref]); await ab(["wait", "250"]);
  let j = await pick();
  if (!j.picked) { await ab(["keyboard", "type", value]); await ab(["wait", "500"]); j = await pick(); }
  if (!j.picked) { await ab(["press", "Escape"]); return { ok: false, out: `✗ no option "${value}" (open options: ${JSON.stringify(j.sample ?? [])})` }; }
  const c = await ab(["click", "[data-aide-pick]"]);
  return { ok: c.code === 0, out: c.code === 0 ? `chose "${j.picked}"` : c.out };
}

// ---- Hands: one agent-browser session per application, all on Aide's one connection (2026-12-03) ----------------------
// "let's apply" opens the posting in a background tab of its own and gives it a hand. Every hand connects to cdpmux.mjs, which
// holds the single connection to Chrome (one "Allow remote debugging?" per Chrome start) and shows each hand only its own
// tabs. Nothing a hand does raises a tab or the window; only show() does, when the user presses "open and view".
const MUX_PORT = Number(process.env.AIDE_MUX_PORT ?? (CDP ? 9561 : 9560));
const MUX = `http://127.0.0.1:${MUX_PORT}`;
const AIDE_HOME = () => process.env.AIDE_HOME ?? join(homedir(), ".aide");

// ---- Where Aide's hands work (applications 2026-12-07; tours, research and everything else 2026-12-10) --------------
// Default: Aide's own Chrome (the dedicated profile, CDP 9444, its own connection on 9561). The user does not watch the fill;
// they open the filled tab ("open and view"), check it and press send. Measured before the switch (2026-12-07): 12 real ATS forms
// opened at once in 9 s without taking the screen; some sites are signed in there, some ask a sign-in.
// The user's Chrome is connected only when they chose it for applications: settings applyInUserChrome = 1 (Command Center
// switch), or AIDE_APPLY_IN=user. Otherwise nothing connects to it, so Chrome never asks to allow remote debugging.
// What the user sees is read without any connection, through the accessibility tree (cc/page.ts).
export type Where = "dedicated" | "user";
// the switch is read from the repo's config/settings.json each time (Command Center may write it while Aide runs; the tool
// servers run in other folders, where settings() would read defaults)
const SETTINGS_FILE = new URL("../../config/settings.json", import.meta.url).pathname;
const inUserChrome = () => { try { return Number(JSON.parse(readFileSync(SETTINGS_FILE, "utf8")).applyInUserChrome ?? 0) === 1; } catch { return false; } };
/** May Aide connect to the user's own Chrome at all? Only when the user switched applications to it. */
export const userChromeAllowed = (): boolean => process.env.AIDE_APPLY_IN === "user" || (process.env.AIDE_APPLY_IN !== "dedicated" && inUserChrome());
const NOT_THE_USERS = L("사용자 크롬에는 붙지 않아요 (에이드 전용 크롬을 써요)", "I do not work in your own Chrome (I use Aide's Chrome)");
export const applyWhere = (): Where => (process.env.AIDE_APPLY_IN === "user" || process.env.AIDE_APPLY_IN === "dedicated"
  ? process.env.AIDE_APPLY_IN : CDP ? "dedicated" : inUserChrome() ? "user" : "dedicated");
const DEDI_CDP = process.env.AIDE_DEDICATED_CDP ?? process.env.VS_CDP_PORT ?? "9444";
const DEDI_MUX = Number(process.env.AIDE_DEDICATED_MUX_PORT ?? 9561);
const DEDI_PROFILE = process.env.VS_BROWSER_PROFILE ?? new URL("../../browser-data", import.meta.url).pathname;
type Conn = { port: number; cdp: string };
const USER_CONN: Conn = { port: MUX_PORT, cdp: CDP };
/** the connection a new application's hand goes through */
export function applyConn(): Conn {
  if (CDP) return USER_CONN; // tests and the old switch: AIDE_AB_CDP already points the whole module at a Chrome of its own
  return applyWhere() === "dedicated" ? { port: DEDI_MUX, cdp: DEDI_CDP } : USER_CONN;
}
/** Which Chrome a hand works in (hands from before 2026-12-07 have no "where": the user's Chrome) */
export const handWhere = (h: { where?: Where; mux?: number }): Where => h.where ?? (h.mux && h.mux !== USER_CONN.port ? "dedicated" : CDP ? "dedicated" : "user");
/** tab -> the connection it was opened through (hands.json keeps it across restarts) */
const tabConn = new Map<string, number>();
const portOf = (target: string) => tabConn.get(target) ?? hands().find((h) => h.target === target)?.mux ?? MUX_PORT;
const muxAt = (port: number) => `http://127.0.0.1:${port}`;
const HANDS = () => join(AIDE_HOME(), "work", "hands.json");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** kind "browse": a role's own page hand (src/cc/browse.ts, the ladder's browser rungs), not an application */
export type Hand = { name: string; target: string; url: string; title: string; at: string; wrapper: string; mux?: number; where?: Where; kind?: "browse"; from?: "browse" };

async function muxUp(port = MUX_PORT): Promise<boolean> {
  try { return (await fetch(`${muxAt(port)}/mux/status`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}
// ---- Getting into the user's Chrome: what it needs from the user, asked for at the moment it is needed (2026-12-03) ----
// Aide is used by others too: a missing permission is not an error to read out, it is a step the user is walked through.
// Three things can stand in the way, in this order:
//   "disk"      macOS keeps Aide (run by launchd) and Aide.app from reading Chrome's folder, where Chrome writes the
//               address of its debugging port. Aide.app needs Full Disk Access; the Settings pane is opened for the user.
//   "debugging" Chrome's remote debugging is off: chrome://inspect/#remote-debugging is opened in Chrome.
//   "allow"     Chrome asks "Allow remote debugging?" once for Aide's one connection (cdpmux.mjs).
// Each wait resumes by itself as soon as the user has done it; nothing has to be said again.
export type Need = "disk" | "debugging" | "allow";
let onNeed: ((need: Need) => void) | null = null;
/** How Aide tells the user what is needed (main sets it to its voice). */
export function setOnNeed(fn: ((need: Need) => void) | null) { onNeed = fn; }

const CHROME_DIR = join(homedir(), "Library/Application Support/Google/Chrome");
const HELPER_APP = join(homedir(), "Applications/Aide.app");
/** A JXA script run by Aide.app (its permissions, not node's). */
function helperJxa(script: string, args: string[]): Promise<{ code: number; out: string }> {
  const CACHE = join(homedir(), "Library/Caches/aide"); mkdirSync(CACHE, { recursive: true }); // Aide.app runs scripts only from here
  const id = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, file = join(CACHE, `d-${id}.js`), log = join(CACHE, `d-${id}.json`);
  writeFileSync(file, script);
  return new Promise((res) => execFile("open", ["-n", "-W", HELPER_APP, "--stdout", log, "--stderr", log, "--args", "--osascript", file, ...args], { timeout: 30_000 }, () => {
    try { const ev = JSON.parse(readFileSync(log, "utf8").split("\n").find((l) => l.includes('"osascript"')) ?? "{}"); res({ code: Number(ev.code ?? 1), out: String(ev.out ?? ev.error ?? "") }); }
    catch { res({ code: 1, out: "" }); } finally { rmSync(file, { force: true }); rmSync(log, { force: true }); }
  }));
}
const READ_JXA = `ObjC.import('Foundation'); function run(argv) { const r = (p) => { const s = $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null); return s.isNil() ? null : s.js; };
  const port = r(argv[0] + '/DevToolsActivePort'); if (port !== null) return JSON.stringify({ port });
  return JSON.stringify({ dir: r(argv[0] + '/Local State') !== null }); }`;
/** Chrome's debugging address, or what stands in the way. */
export async function chromeAddress(): Promise<{ ws: string } | { need: "disk" | "debugging" }> {
  const parse = (t: string) => { const [port, path] = t.split("\n"); return port?.trim() && path?.trim() ? `ws://127.0.0.1:${port.trim()}${path.trim()}` : null; };
  try { const ws = parse(readFileSync(join(CHROME_DIR, "DevToolsActivePort"), "utf8")); return ws ? { ws } : { need: "debugging" }; }
  catch (e: any) { if (e?.code === "ENOENT") return { need: "debugging" }; }
  const r = await helperJxa(READ_JXA, [CHROME_DIR]);
  let j: any = {}; try { j = JSON.parse(r.out); } catch {}
  if (typeof j.port === "string") { const ws = parse(j.port); return ws ? { ws } : { need: "debugging" }; }
  return { need: j.dir ? "debugging" : "disk" }; // Chrome's folder readable but no port file: debugging is off
}
/** Opens the place where the user gives what is needed. */
async function openFor(need: "disk" | "debugging") {
  if (need === "disk") {
    execFile("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"]);
    execFile("open", ["-R", HELPER_APP]); // Aide.app shown in Finder, to drag into the list if it is not there
  } else {
    await helperJxa(`function run() { const c = Application('Google Chrome'); c.activate(); const w = c.windows.length ? c.windows[0] : c.Window().make();
      const t = c.Tab({ url: 'chrome://inspect/#remote-debugging' }); w.tabs.push(t); w.activeTabIndex = w.tabs.length; return 'ok'; }`, []);
  }
}

const muxStarting = new Map<number, Promise<string | null>>();
/** null when the shared connection is up. The first time after Chrome starts, this walks the user through what is
 *  missing (up to 5 minutes each) and the one "Allow" in Chrome. With conn = Aide's own Chrome: that Chrome is started
 *  (in the background, no window) when it is not running, and nothing is asked of the user. */
export function ensureMux(conn: Conn = applyConn()): Promise<string | null> {
  const MUX = muxAt(conn.port), MUX_PORT = conn.port, CDP = conn.cdp;
  const going = muxStarting.get(MUX_PORT);
  if (going) return going;
  const p = (async () => {
    if (CDP && conn !== USER_CONN) { // Aide's own Chrome: started here when it is off (a Mac restart, the user quit it)
      // raised once by "open and view" and left with blank tabs only: started again hidden, or its next window shows on the
      // user's screen (2026-12-09, dedicated.ts rehideDedicatedChrome). Never while a hand of Aide's works in it.
      const busy = hands().some((h) => (h.mux ?? MUX_PORT) === MUX_PORT && handAlive(h.name));
      const did = await rehideDedicatedChrome(Number(CDP), DEDI_PROFILE, busy).catch(() => "");
      if (did) { console.log(`  (Aide Chrome: it was no longer hidden after being brought to the front, so relaunched it hidden)`); for (let i = 0; i < 20 && (await muxUp(MUX_PORT)); i++) await sleep(250); } // its old connection goes with it
      try { await launchDedicatedChrome(Number(CDP), DEDI_PROFILE); } catch (e: any) { return L(`Aide의 크롬을 켜지 못했어요 (${String(e?.message ?? e).slice(0, 80)})`, `Could not start Aide's Chrome (${String(e?.message ?? e).slice(0, 80)})`); }
    }
    if (await muxUp(MUX_PORT)) {
      // a connection started before the send guard (or an older one) is replaced once no hand works on it: the guard lives in it.
      // The user's Chrome asks "Allow" once more for the new one (the walk-through below says so).
      const st: any = await fetch(`${MUX}/mux/status`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).catch(() => null);
      // "works": a hand Aide keeps on it, a hand holding a tab, or anything connected now (names left over with no tab do not count)
      const busy = hands().some((h) => (h.mux ?? MUX_PORT) === MUX_PORT) || Object.values(st?.hands ?? {}).some((t: any) => t?.length) || (st?.clients ?? []).length;
      if (!st || st.guard === GUARD_V || process.env.AIDE_MUX_GUARD === "0" || busy) return null;
      try { process.kill(Number(st.pid), "SIGTERM"); } catch {}
      for (let i = 0; i < 20 && (await muxUp(MUX_PORT)); i++) await sleep(250);
    }
    let upstream = "";
    if (!CDP) {
      if (!userChromeAllowed()) return NOT_THE_USERS; // never asked of the user (disk access, remote debugging, "Allow")
      let asked: string | null = null;
      for (const until = Date.now() + 5 * 60_000; ;) {
        const a = await chromeAddress();
        if ("ws" in a) { upstream = a.ws; break; }
        if (asked !== a.need) { asked = a.need; onNeed?.(a.need); await openFor(a.need); } // each need asked once, then waited for
        if (Date.now() > until) return a.need === "disk" ? L("Aide에 전체 디스크 접근 권한이 없어서 크롬에 붙지 못했어요", "Aide has no Full Disk Access, so it could not connect to Chrome") : L("크롬의 원격 디버깅이 꺼져 있어요 (chrome://inspect/#remote-debugging)", "Remote debugging is off in Chrome (chrome://inspect/#remote-debugging)");
        await sleep(2000);
      }
      onNeed?.("allow");
    }
    // AIDE_AB_CDP says which Chrome: "" = the user's (by its address), a port = a Chrome of Aide's own
    const p = spawn(process.execPath, [new URL("./cdpmux.mjs", import.meta.url).pathname], { detached: true, stdio: "ignore", env: { ...process.env, AIDE_AB_CDP: CDP, AIDE_MUX_PORT: String(MUX_PORT), AIDE_HOME: AIDE_HOME(), AIDE_MUX_UPSTREAM: upstream } });
    p.unref();
    for (let i = 0; i < 240; i++) {
      if (await muxUp(MUX_PORT)) return null;
      if (p.exitCode !== null) return p.exitCode === 2 ? L("크롬이 연결을 받지 않았어요 (허용 창에서 거절했거나 크롬이 다시 켜졌어요)", "Chrome did not accept the connection (it was denied, or Chrome restarted)") : L(`크롬 연결이 끊겼어요 (${p.exitCode})`, `The connection to Chrome was lost (${p.exitCode})`);
      await sleep(500);
    }
    return L("크롬 연결을 기다리다 멈췄어요 (크롬의 허용 창을 확인해 주세요)", "Gave up waiting for Chrome (please check for its Allow window)");
  })().finally(() => { muxStarting.delete(MUX_PORT); });
  muxStarting.set(MUX_PORT, p);
  return p;
}

export const handAlive = (name: string) => { try { process.kill(Number(readFileSync(join(homedir(), ".agent-browser", `${name}.pid`), "utf8").trim()), 0); return true; } catch { return false; } };
export function hands(): Hand[] { try { const l = JSON.parse(readFileSync(HANDS(), "utf8")); return Array.isArray(l) ? l : []; } catch { return []; } }
/** A Writer filled its application in a page hand (browse) of its own: that hand becomes the application's. It is kept over a
 *  restart like any application hand and no longer closed as a stray page (2026-12-09, Initech in Aide's Chrome). */
export function claimBrowse(name: string): Hand | undefined {
  const l = hands(), i = l.findIndex((x) => x.name === name && x.kind === "browse");
  if (i < 0) return undefined;
  const { kind: _k, ...rest } = l[i];
  l[i] = { ...rest, from: "browse" };
  keepHands(l);
  return l[i];
}
function keepHands(l: Hand[]) { mkdirSync(join(AIDE_HOME(), "work"), { recursive: true }); writeFileSync(HANDS(), JSON.stringify(l, null, 1)); }

/** The tab a hand is on now, without a hand command: the one its last command went to (cdpmux /mux/targets "active"), else
 *  its recorded tab while it is still open, else its newest. "" when the connection cannot say. */
async function handTab(h: Hand): Promise<string> {
  let list: any[] = [];
  try { const j: any = await (await fetch(`${muxAt(h.mux ?? portOf(h.target))}/mux/targets`, { signal: AbortSignal.timeout(3000) })).json(); list = Array.isArray(j) ? j : []; } catch { return ""; }
  const mine = list.filter((x) => x.hand === h.name);
  const t = (mine.find((x) => x.active) ?? mine.find((x) => x.targetId === h.target) ?? mine.at(-1))?.targetId ?? "";
  if (t) tabConn.set(t, h.mux ?? portOf(h.target));
  return t;
}

/** One command on one hand. Never runs unconnected (agent-browser would launch a browser of its own). */
export async function handAb(name: string, args: string[], timeoutMs = 60_000): Promise<{ code: number; out: string; ms: number }> {
  const t0 = Date.now();
  if (!handAlive(name)) return { code: 1, out: `hand ${name} is not connected`, ms: 0 };
  // Aide's own read (src/cc/sent.ts READ_MARK): through Aide's connection to the tab the hand is on, so the send guard is not
  // armed by it (only a Writer's hand command arms it). A Writer never calls handAb: its bin/ab sends every eval through the hand.
  if (args[0] === "eval" && args.length === 2 && args[1].startsWith("/*aide:read*/")) {
    const h = hands().find((x) => x.name === name);
    const target = h ? await handTab(h) : "";
    if (target) {
      const r = await evalTab(target, args[1], timeoutMs);
      if (r === undefined) return { code: 1, out: "tab_gone", ms: Date.now() - t0 };
      return r.error ? { code: 1, out: r.error, ms: Date.now() - t0 } : { code: 0, out: JSON.stringify(r.value ?? null), ms: Date.now() - t0 };
    }
  }
  const r = await run(["--session", name, "--pin-tab", ...args], timeoutMs);
  return { ...r, ms: Date.now() - t0 };
}

/** A posting in a background tab of its own, with a hand on it that keeps running while the user looks elsewhere. */
export async function openHand(url: string, title = "", o: { where?: Where; kind?: "browse" } = {}): Promise<{ ok: true; hand: Hand } | { ok: false; why: string }> {
  // where: a role's page hand picks the Chrome (browse.ts: Aide's own first, the user's signed-in one next); applications follow the setting
  const conn = !o.where || CDP ? applyConn() : o.where === "dedicated" ? { port: DEDI_MUX, cdp: DEDI_CDP } : USER_CONN, MUX = muxAt(conn.port), MUX_PORT = conn.port;
  const why = await ensureMux(conn); if (why) return { ok: false, why };
  const name = `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
  const made = await fetch(`${MUX}/mux/create?hand=${name}&url=${encodeURIComponent(url)}`, { method: "POST" }).then((r) => r.json()).catch((e) => ({ error: String(e?.message ?? e) }));
  if (!made?.targetId) return { ok: false, why: L(`탭을 열지 못했어요: ${made?.error ?? "?"}`, `Could not open the tab: ${made?.error ?? "?"}`) };
  const c = await run(["--session", name, "--idle-timeout", "0", "connect", `ws://127.0.0.1:${MUX_PORT}/devtools/browser/${name}`], 60_000);
  if (c.code !== 0 || !handAlive(name)) { // no orphan tab is left in the user's Chrome
    try { process.kill(Number(readFileSync(join(homedir(), ".agent-browser", `${name}.pid`), "utf8").trim()), "SIGTERM"); } catch {}
    await fetch(`${MUX}/mux/drop?hand=${name}`, { method: "POST" }).catch(() => null);
    await fetch(`${MUX}/mux/close?target=${made.targetId}`, { method: "POST" }).catch(() => null);
    return { ok: false, why: L(`손을 붙이지 못했어요: ${c.out.trim().slice(0, 160)}`, `Could not connect to the tab: ${c.out.trim().slice(0, 160)}`) };
  }
  await handAb(name, ["tab", "keep", "live"], 15_000);
  for (let i = 0; i < 40; i++) { // the page loads in the background (frames run: the tab is kept live)
    const r = await handAb(name, ["eval", "document.readyState"], 10_000);
    if (r.code === 0 && /complete|interactive/.test(r.out)) break;
    await sleep(500);
  }
  const dir = join(AIDE_HOME(), "work", "hands", name);
  mkdirSync(dir, { recursive: true });
  const wrapper = join(dir, "ab");
  // a path with no spaces: the Writer runs AB=<path>; $AB … and zsh does not split a variable
  writeFileSync(wrapper, `#!/bin/sh\nAIDE_AB_SESSION=${name} exec "${new URL("./bin/ab", import.meta.url).pathname}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  // mux: bin/ab asks it what the send guard stopped, and every later look at this tab goes through it
  const hand: Hand = { name, target: made.targetId, url, title, at: new Date().toISOString(), wrapper, mux: MUX_PORT, where: conn === USER_CONN && !CDP ? "user" : "dedicated", ...(o.kind ? { kind: o.kind } : {}) };
  tabConn.set(made.targetId, MUX_PORT);
  keepHands([...hands().filter((h) => h.name !== name), hand]);
  return { ok: true, hand };
}

/** The Writer is done with it and the send was seen (or the watch ended): the session goes, the tab stays for the user. */
export async function closeHand(name: string): Promise<void> {
  try { process.kill(Number(readFileSync(join(homedir(), ".agent-browser", `${name}.pid`), "utf8").trim()), "SIGTERM"); } catch {}
  const h = hands().find((x) => x.name === name); if (h?.mux) tabConn.set(h.target, h.mux); // the tab stays: later looks still find it
  await fetch(`${muxAt(h?.mux ?? MUX_PORT)}/mux/drop?hand=${name}`, { method: "POST" }).catch(() => null);
  keepHands(hands().filter((h) => h.name !== name));
  try { rmSync(join(AIDE_HOME(), "work", "hands", name), { recursive: true, force: true }); } catch {}
}

/** A role's page hand is done: the session goes and so does its tab (it was Aide's own background tab, never the user's). */
export async function closeBrowse(name: string): Promise<void> {
  const h = hands().find((x) => x.name === name);
  await closeHand(name);
  if (h?.target) await fetch(`${muxAt(h.mux ?? MUX_PORT)}/mux/close?target=${h.target}`, { method: "POST" }).catch(() => null);
}

/** Mark the button that sends (the user presses it) and scroll to it. Read-mostly: an outline, nothing clicked. */
export const SHOW_JS = `(() => {
  const SEND = ${SEND.toString()};
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const all = [...document.querySelectorAll('button, input[type=submit], [role=button], a[role=button]')].filter(vis);
  const b = all.filter((e) => SEND.test((e.innerText || e.value || e.getAttribute('aria-label') || '').trim())).pop();
  if (!b) return '';
  b.scrollIntoView({ block: 'center' });
  b.style.outline = '3px solid #f59e0b'; b.style.outlineOffset = '3px';
  return (b.innerText || b.value || b.getAttribute('aria-label') || '').trim().slice(0, 60);
})()`;

/** One expression in a tab, by its target id, through Aide's one connection (no hand needed). undefined when the tab or the
 *  connection is gone; { error } when the page threw. Never starts the connection (callers poll with it). */
export async function evalTab(target: string, expr: string, timeoutMs = 15_000): Promise<{ value: any; error?: string } | undefined> {
  try {
    const r = await fetch(`${muxAt(portOf(target))}/mux/eval?target=${encodeURIComponent(target)}`, { method: "POST", body: expr, signal: AbortSignal.timeout(timeoutMs) });
    const j: any = await r.json();
    if (!r.ok) return undefined; // no such target (closed) or the connection is down
    return { value: j?.value ?? null, error: j?.error };
  } catch { return undefined; }
}

/** One expression in the tab of Aide's own Chrome that shows this posting (same address without its query), for the send
 *  check after a restart (cc/main.ts recoverSent). undefined when that Chrome's connection is not up or no tab matches:
 *  never starts anything. */
export async function evalOwnByUrl(url: string, expr: string): Promise<string | undefined> {
  if (CDP || !(await muxUp(DEDI_MUX))) return undefined;
  const bare = (u: string) => String(u).split(/[?#]/)[0].replace(/\/$/, "");
  try {
    const l: any[] = await (await fetch(`${muxAt(DEDI_MUX)}/mux/targets`, { signal: AbortSignal.timeout(3000) })).json();
    const t = l.find((x) => x.type === "page" && bare(x.url) === bare(url)) ?? l.find((x) => x.type === "page" && bare(x.url).startsWith(bare(url)));
    if (!t) return undefined;
    tabConn.set(t.targetId, DEDI_MUX);
    const r = await evalTab(t.targetId, expr);
    return r && !r.error ? String(r.value ?? "") : undefined;
  } catch { return undefined; }
}

/** The open tabs (page targets) of the Chrome Aide's hands work in. [] when its connection is down. */
export async function tabs(): Promise<{ targetId: string; url: string; title: string }[]> {
  const port = applyConn().port;
  try {
    const j: any = await (await fetch(`${muxAt(port)}/mux/targets`, { signal: AbortSignal.timeout(3000) })).json();
    const l: any[] = (Array.isArray(j) ? j : j?.targets ?? []).filter((x: any) => x.type === "page");
    for (const x of l) tabConn.set(x.targetId, port);
    return l;
  } catch { return []; }
}
/** That tab in front of its window (the user asked to see it). */
export async function activateTab(target: string): Promise<boolean> {
  try { return !!(await (await fetch(`${muxAt(portOf(target))}/mux/activate?target=${encodeURIComponent(target)}`, { method: "POST", signal: AbortSignal.timeout(5000) })).json())?.ok; } catch { return false; }
}

/** The screen with the user's keyboard focus (macOS main screen), visible part, as "left,top,width,height" with a top-left
 *  origin (the window coordinates Chrome uses). "" when it cannot be read. */
function userScreen(): Promise<string> {
  const js = `ObjC.import('AppKit'); const s = $.NSScreen.mainScreen, p = $.NSScreen.screens.objectAtIndex(0).frame, v = s.visibleFrame;
    [Math.round(v.origin.x), Math.round(p.size.height - v.origin.y - v.size.height), Math.round(v.size.width), Math.round(v.size.height)].join(',')`;
  return new Promise((res) => execFile("osascript", ["-l", "JavaScript", "-e", js], { timeout: 3000 }, (_e, o) => res(/^-?\d+,-?\d+,\d+,\d+$/.test(String(o).trim()) ? String(o).trim() : "")));
}

/** The hand's tab as it is now. A hand can leave its first tab (a SmartRecruiters form: the Writer opened the
 *  posting with `tab new`, it loaded in the form's tab, and its `tab close` then closed that one; the form was filled again
 *  in a tab of its own). Aide kept the closed tab's id, so "Open and view" never came and the bar was never put on the form.
 *  The tab it holds still open: unchanged. Gone: the hand's open tab (the connection knows which tabs each hand made),
 *  the one the hand is on when there are several. h.target and hands.json are updated in place; returns the target. */
export async function follow(h: Pick<Hand, "name" | "target"> & Partial<Hand>): Promise<string> {
  const port = h.mux ?? portOf(h.target);
  let list: { targetId: string; url: string; hand?: string | null }[] = [];
  try { const j: any = await (await fetch(`${muxAt(port)}/mux/targets`, { signal: AbortSignal.timeout(3000) })).json(); list = Array.isArray(j) ? j : []; } catch { return h.target; }
  if (!list.length || list.some((x) => x.targetId === h.target)) return h.target;
  const mine = list.filter((x) => x.hand === h.name);
  if (!mine.length) return h.target;
  let pick = mine[mine.length - 1];
  if (mine.length > 1 && handAlive(h.name)) { // several: the one the hand itself is on
    const r = await handAb(h.name, ["eval", "location.href"], 10_000);
    const at = r.code === 0 ? String(r.out).trim().split("\n")[0].replace(/^"|"$/g, "") : "";
    pick = mine.find((x) => x.url === at) ?? pick;
  }
  const was = h.target;
  h.target = pick.targetId; tabConn.set(pick.targetId, port);
  keepHands(hands().map((x) => (x.name === h.name ? { ...x, target: pick.targetId } : x)));
  console.log(`  (hand ${h.name}: tab changed ${was.slice(0, 8)} → ${pick.targetId.slice(0, 8)})`);
  return pick.targetId;
}

/** "Open and view": the filled tab comes to the front, with the send button marked. The only place Aide raises a tab. */
export async function show(h: Pick<Hand, "target"> & Partial<Hand>): Promise<{ ok: boolean; send?: string; why?: string; gone?: boolean; window?: string }> {
  const port = h.mux ?? portOf(h.target), MUX = muxAt(port);
  const conn: Conn = port === USER_CONN.port ? USER_CONN : { port, cdp: DEDI_CDP };
  const why = await ensureMux(conn); if (why) return { ok: false, why };
  if (h.name) await follow(h as Pick<Hand, "name" | "target">); // the hand may have moved to another tab of its own
  // the bar over its written answers (rewrite, less AI, grounds…: src/essay-bar.ts), put there again in case the page reloaded
  await import("../essay-bar.js").then((m) => m.watchHand(h.target, h.url ?? "", h.title ?? "")).catch(() => {});
  const send = await fetch(`${MUX}/mux/eval?target=${h.target}`, { method: "POST", body: SHOW_JS }).then((r) => r.json()).then((j) => String(j?.value ?? "")).catch(() => "");
  // the tab is not there: closed, or Aide's own Chrome was quit (a Mac restart): what was typed in it went with it
  const a = await raise(h.target, port);
  if (!a.ok) return { ok: false, why: a.why, gone: a.gone };
  return { ok: true, send, ...(a.window ? { window: a.window } : {}) };
}

/** A tab in front of the user: its window, then its Chrome. Only on the user's own press or yes ("Open and view", a sign-in
 *  screen they agreed to see). */
export async function raise(target: string, port = portOf(target)): Promise<{ ok: boolean; why?: string; gone?: boolean; window?: string }> {
  const cdp = port === USER_CONN.port ? USER_CONN.cdp : DEDI_CDP;
  // Aide's own Chrome: its window comes to the screen the user works on, if it is minimized or not on that screen
  const scr = cdp ? await userScreen() : "";
  const a = await fetch(`${muxAt(port)}/mux/activate?target=${target}${scr ? `&screen=${scr}` : ""}`, { method: "POST" }).then((r) => r.json()).catch((e) => ({ error: String(e?.message ?? e) }));
  if (!a?.ok) return { ok: false, why: a?.error ?? L("탭이 닫혔어요", "the tab is closed"), gone: !a?.error || /target|not found/i.test(String(a.error)) };
  // Chrome itself comes in front (the window with that tab). Which Chrome: the one this connection is to.
  const pick = cdp ? `grep -- "--remote-debugging-port=${cdp}"` : `grep "Google Chrome.app/Contents/MacOS/Google Chrome" | grep -v -- "--remote-debugging-port"`;
  const pid = await new Promise<string>((res) => execFile("sh", ["-c", `ps -axo pid=,command= | ${pick} | grep -v -- "--type=" | grep -v grep | awk '{print $1}' | head -1`], (_e, o) => res(String(o ?? "").trim())));
  if (pid) execFile("osascript", ["-l", "JavaScript", "-e", `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}).activateWithOptions(2)`], () => {});
  return { ok: true, ...(a.window ? { window: a.window } : {}) };
}

/** What the hand's tab shows now (fields and the way into the form), for ats_map. */
export async function handPage(name: string): Promise<{ fields: string; ways: Way[] }> { return pageNowWith((a) => handAb(name, a)); }
