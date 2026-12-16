// One Chrome tab, reached the way Aide reaches the user's Chrome: Apple Events run by Aide.app (so the Chrome
// permission belongs to Aide, not node). Plain ESM so both the Aide process and the tool servers can import it.
//   AIDE_CHROME_PIN="WIN:TAB"  work on that tab only (night runs: a background tab in a separate window). Otherwise the
//   front Chrome window's active tab. Never brings Chrome forward, never opens or switches tabs.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

const HELPER = join(homedir(), "Applications/Aide.app");
const CACHE = join(homedir(), "Library/Caches/aide"); mkdirSync(CACHE, { recursive: true }); // Aide.app runs scripts only from here
const JXA = `ObjC.import('Foundation');
function run(argv) {
  const q = JSON.parse(argv[0]); const c = Application('Google Chrome');
  let w, t;
  if (q.win) { w = c.windows.byId(q.win); t = q.prefix ? w.tabs().find((x) => String(x.url()).startsWith(q.prefix)) : q.tab ? w.tabs.byId(q.tab) : w.activeTab(); if (!t) return JSON.stringify({ error: 'pinned tab not found' }); }
  else { if (!c.windows().length) return JSON.stringify({ error: 'no chrome window' }); w = c.windows[0]; t = w.activeTab(); }
  if (q.mode === 'info') return JSON.stringify({ win: w.id(), tab: t.id(), url: t.url(), title: t.title() });
  const src = $.NSString.stringWithContentsOfFileEncodingError(q.file, $.NSUTF8StringEncoding, null).js;
  const r = t.execute({ javascript: src }); return r == null ? '' : String(r);
}`;
let seq = 0;
function helper(arg) {
  const id = `${process.pid}-${Date.now()}-${++seq}`, file = join(CACHE, `j-${id}.js`), log = join(CACHE, `j-${id}.json`);
  writeFileSync(file, JXA);
  return new Promise((res, rej) => execFile("open", ["-n", "-W", HELPER, "--stdout", log, "--stderr", log, "--args", "--osascript", file, arg], { timeout: 30000 }, (err) => {
    try {
      if (err) return rej(err);
      const line = readFileSync(log, "utf8").split("\n").find((l) => l.includes('"osascript"')) ?? "{}"; const ev = JSON.parse(line);
      if (ev.error || ev.code !== 0) return rej(new Error(ev.err || ev.error || "jxa failed"));
      res(ev.out);
    } catch (e) { rej(e); } finally { rmSync(file, { force: true }); rmSync(log, { force: true }); }
  }));
}
// AIDE_CHROME_PIN = "WIN:TAB" or "WIN:@url-prefix" (a tab id can change when Chrome discards a background tab)
const pin = () => { const p = process.env.AIDE_CHROME_PIN; if (!p) return {}; const i = p.indexOf(":"); const win = Number(p.slice(0, i)), rest = p.slice(i + 1); return rest.startsWith("@") ? { win, prefix: rest.slice(1) } : { win, tab: Number(rest) }; };
let target = null; // fixed for one Aide turn so a tab switch mid-work does not move the work
export async function info() { const r = JSON.parse(await helper(JSON.stringify({ mode: "info", ...pin() }))); if (r.error) throw new Error(r.error); return r; }
export async function lock() { const i = await info(); target = pin().prefix ? pin() : { win: Number(i.win), tab: Number(i.tab) }; return i; }
export function unlock() { target = null; }
async function exec(code) {
  const file = join(CACHE, `c-${process.pid}-${Date.now()}-${++seq}.js`); writeFileSync(file, code);
  try { return await helper(JSON.stringify({ mode: "exec", ...(target ?? pin()), file })); } finally { rmSync(file, { force: true }); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Run an async function body in the page world (the page's own React/Angular state is visible there); falls back to
 *  the isolated world when the page blocks inline scripts. Returns {ok, result} or {ok:false, why}. */
export async function run(body, opts = {}) {
  // one retry: a background tab Chrome just restored, or a busy helper, can miss the first call
  const r = await runOnce(body, opts).catch((e) => ({ ok: false, why: String(e?.message ?? e).slice(0, 200) }));
  if (r.ok || !/could not start|timed out|Can't get|not found|helper|jxa/i.test(r.why)) return r;
  await sleep(1500);
  return runOnce(body, opts).catch((e) => ({ ok: false, why: String(e?.message ?? e).slice(0, 200) }));
}
async function runOnce(body, { maxMs = 120000, filePath } = {}) {
  const pre = filePath ? `const __file = new File([Uint8Array.from(atob(${JSON.stringify(readFileSync(filePath).toString("base64"))}), (c) => c.charCodeAt(0))], ${JSON.stringify(filePath.split("/").pop())}, { type: "application/pdf" });\n` : "";
  const runCode = `(async () => {\n${pre}${body}\n})()`, attr = "data-aide-v2", slot = "__aideV2";
  const main = `${runCode}.then((r) => document.documentElement.setAttribute("${attr}", JSON.stringify(r === undefined ? null : r)), (e) => document.documentElement.setAttribute("${attr}", JSON.stringify({ error: String((e && e.stack) || e) })));`;
  let s = await exec(`(() => { const root = document.documentElement; window.${slot} = null; root.removeAttribute("${attr}");
    const add = (text) => { const el = document.createElement("script"); el.textContent = text; root.appendChild(el); el.remove(); };
    try { add('document.documentElement.setAttribute("data-aide-v2-probe", "1")'); const ok = root.getAttribute("data-aide-v2-probe") === "1"; root.removeAttribute("data-aide-v2-probe"); if (!ok) return "blocked"; add(${JSON.stringify(main)}); } catch (e) { return "blocked"; }
    return "started"; })()`);
  if (s === "blocked") s = await exec(`window.${slot} = null;\n${runCode}.then((r) => { window.${slot} = JSON.stringify(r === undefined ? null : r); }, (e) => { window.${slot} = JSON.stringify({ error: String((e && e.stack) || e) }); });\n"started"`);
  if (s !== "started") return { ok: false, why: `could not start a script in the tab (${String(s).slice(-160)})` };
  for (let i = 0; i < maxMs / 400; i++) {
    await sleep(400);
    const r = await exec(`(() => { const root = document.documentElement, v = root.getAttribute("${attr}") || window.${slot} || ""; if (v) root.removeAttribute("${attr}"); return v; })()`).catch(() => "");
    if (r) { try { const j = JSON.parse(r); return j && j.error ? { ok: false, why: String(j.error).slice(0, 400) } : { ok: true, result: j }; } catch { return { ok: false, why: "unreadable result" }; } }
  }
  return { ok: false, why: "timed out" };
}
const HANDS = readFileSync(new URL("./hands.js", import.meta.url), "utf8");
/** The hands (hands.js) loaded with a short body: scan(), apply(ops), state(). */
export const hands = (body, opts) => run(`${HANDS}\n${body}`, opts);
/** Visible text of the tab (for judging a posting). */
export const text = (max = 12000) => run(`return { url: location.href, title: document.title, text: document.body.innerText.slice(0, ${max}) };`, { maxMs: 20000 });
/** Ask the hands to stop between ops (the user said stop). */
export const cancel = () => exec(`document.documentElement.setAttribute("data-aide-cancel", "1"); "ok"`);
