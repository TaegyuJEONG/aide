// Skill recording step 1: writes down, at the code level, what happened between "remember from now on" and "done" (not video).
//   What is recorded: clicked elements (role, name, selector), input (passwords without the value), page navigation, speech heard.
//   Where:            ~/.aide/recordings/<id>/rec.jsonl (one per line, in time order)
//   How:              plants a small listener in every tab of the automation Chrome (CDP) and receives through Runtime.addBinding.
// Design: command-center/docs/skill-recording-design.md section 3
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { AIDE_HOME } from "./aide-memory.js";
import { targets } from "./cdp.js";
import { bus, emit, type LiveEvent } from "./events.js";
import { ICONS, siteIcon } from "./icons.js";
import { settings } from "./settings.js";
import { core } from "./skills/utterance.js";

const tr = (en: string, ko: string) => (/^ko/i.test(String((settings() as any).locale ?? "")) ? ko : en);

export type RecEntry = { t: "start" | "stop" | "page" | "click" | "fill" | "say" | "aide" | "aideTool"; at: number; [k: string]: unknown };

// The command center tab is not recorded (so that things like the stop-recording button do not get mixed in)
const SKIP = (url: string) => !/^https?:/.test(url) || /^https?:\/\/(localhost|127\.0\.0\.1):88\d\d\b/.test(url);

const BINDING = "__aideRec";
// Listener running inside the page. A person's click has isTrusted=true, Aide's synthetic click has false.
const CAPTURE = `(() => {
  if (window.__aideRecOn) return; window.__aideRecOn = 1;
  const pick = (el) => (el && el.closest && el.closest('button,a,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],input,select,textarea,summary,label')) || el;
  const labelOf = (el) => {
    if (el.labels && el.labels[0]) return el.labels[0].innerText;
    const by = el.getAttribute && el.getAttribute('aria-labelledby');
    if (by) { const l = document.getElementById(by.split(' ')[0]); if (l) return l.innerText; }
    return el.placeholder || '';
  };
  const stable = (c) => !/\\d{3,}|^ember|^ng-|^css-|^sc-|^_|__[a-z0-9]{5,}$/i.test(c);
  const selector = (el) => {
    if (el.id && stable(el.id)) return '#' + CSS.escape(el.id);
    const parts = []; let e = el;
    while (e && e.nodeType === 1 && parts.length < 4) {
      let s = e.tagName.toLowerCase();
      const cls = [...e.classList].filter(stable).slice(0, 2);
      if (cls.length) s += '.' + cls.map((c) => CSS.escape(c)).join('.');
      parts.unshift(s);
      if (e.id && stable(e.id)) { parts[0] = '#' + CSS.escape(e.id); break; }
      e = e.parentElement;
    }
    return parts.join(' > ');
  };
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  const describe = (el) => {
    const isBtnInput = el.tagName === 'INPUT' && /^(submit|button|reset)$/.test(el.type);
    return {
      tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || '', type: el.type || '',
      name: clean(el.getAttribute('aria-label') || labelOf(el) || (el.tagName === 'INPUT' && !isBtnInput ? '' : el.innerText) || (isBtnInput ? el.value : '') || el.title),
      nameAttr: el.getAttribute('name') || '', href: el.tagName === 'A' ? el.href : undefined, selector: selector(el),
    };
  };
  const send = (o) => { try { window.${BINDING}(JSON.stringify({ ...o, url: location.href, title: document.title })); } catch (_) {} };
  addEventListener('click', (e) => send({ t: 'click', by: e.isTrusted ? 'user' : 'aide', el: describe(pick(e.target)) }), true);
  addEventListener('change', (e) => {
    const el = e.target; if (!el || !('value' in el)) return;
    const secret = el.type === 'password' || /password|one-time-code|cc-/.test(el.autocomplete || '');
    const value = secret ? null : el.type === 'file' ? [...(el.files || [])].map((f) => f.name).join(', ') : el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : String(el.value).slice(0, 500);
    send({ t: 'fill', by: e.isTrusted ? 'user' : 'aide', el: describe(el), value, secret });
  }, true);
})()`;

type Sock = { ws: WebSocket; script?: string; seq: number };
const rec = { on: false, id: "", dir: "", started: 0, count: 0 };
// The recording line in the Aide box (coworker puts it into ui.json). Only the last 3 steps.
type BoxRec = { started: number; count: number; steps: { text: string; icon: string }[] } | null;
let boxSteps: { text: string; icon: string }[] = [];
let listener: ((r: BoxRec) => void) | null = null;
export const onChange = (f: (r: BoxRec) => void) => void (listener = f);
const notify = () => listener?.(rec.on ? { started: rec.started, count: rec.count, steps: boxSteps.slice(-3) } : null);
function boxStep(e: any) {
  const el = e.el ?? {};
  const name = String(el.name || el.nameAttr || el.tag || "").slice(0, 60);
  if (e.t === "click") return { icon: ICONS.click, text: tr(`Click ${name}`, `${name} 누르기`) };
  if (e.t === "fill") return { icon: ICONS.type, text: e.secret ? tr(`${name || "Password"} (not saved)`, `${name || "비밀번호"} (저장 안 함)`) : tr(`Fill ${name}`, `${name} 입력`) };
  if (e.t === "page") return { icon: siteIcon(String(e.url)), text: hostOf(String(e.url)) };
  if (e.t === "aide") return { icon: ICONS.ai, text: `Aide: “${String(e.text).slice(0, 56)}”` };
  if (e.t === "aideTool") return { icon: "sf:wrench.and.screwdriver.fill", text: String(e.text).slice(0, 60) };
  return { icon: ICONS.voice, text: `“${String(e.text).slice(0, 60)}”` };
}

// What Aide said and the tools it used during recording are also steps (records the whole process of working together with the user). The recording skill's own guidance messages are left out.
let quiet = false;
let lastAideTool = 0;
/** Aide's words coming from inside this are not recorded (recording start and end notices) */
export function silently(f: () => void) {
  quiet = true;
  try {
    f();
  } finally {
    quiet = false;
  }
}
const SKIP_TOOLS = new Set(["skill", "recipe", "memory_loaded"]);
function onLive(e: LiveEvent) {
  if (!rec.on || quiet) return;
  if (e.type === "say" && e.text?.trim()) write({ t: "aide", text: e.text.trim() });
  if (e.type === "tool" && !SKIP_TOOLS.has(String(e.tool))) {
    lastAideTool = Date.now();
    write({ t: "aideTool", tool: e.tool, text: e.text ?? e.tool, args: summarizeArgs(e.args) });
  }
}
const summarizeArgs = (a: any) => (a && typeof a === "object" ? JSON.parse(JSON.stringify(a, (_k, v) => (typeof v === "string" ? v.slice(0, 200) : v))) : undefined);
const socks = new Map<string, Sock>();
let poll: ReturnType<typeof setInterval> | null = null;

export const active = () => rec.on;
export const status = () => ({ on: rec.on, id: rec.id, started: rec.started, count: rec.count, dir: rec.dir });

// Words that turn recording on and off. These words themselves are not put into the record.
// Words turn recording on or off only when the whole utterance is that command (D55): "start recording" (녹화 시작) or "stop recording" (기록 그만) inside a longer utterance is just a mention
const ASK = "(?:\\s*(?:해|하자|할게|할래|해\\s*줘|해\\s*줄래|해\\s*주세요|해\\s*둬|해\\s*놔|게|자|래|어|어\\s*줘|어\\s*줄래|시작(?:해|하자|할게|해\\s*줘)?))?요?";
const START_RE = new RegExp(`^(?:(?:(?:지금|이제)\\s*부터\\s*(?:(?:내가\\s*)?(?:하는|할)\\s*(?:거|것|걸|일)(?:을|를)?\\s*)?(?:(?:잘|좀)\\s*)?(?:기억|녹화|기록)|(?:새\\s*)?스킬(?:을)?\\s*(?:하나\\s*)?(?:만들|작성|녹화|기록)|(?:녹화|기록)\\s*(?=시작|해))${ASK}|(?:(?:let'?s\\s+)?(?:start|begin)\\s+recording|record\\s+(?:a\\s+)?skill|remember\\s+(?:this|what\\s+i\\s+do)\\s+from\\s+now(?:\\s+on)?)(?:\\s+please)?)$`, "i");
const STOP_RE = /^(?:(?:다\s*)?(?:됐어|끝|끝났어|여기까지|stop|done|that'?s\s+it)요?|(?:(?:여기서|여기까지)\s*)?(?:녹화|기록)[은는을를도이가\s]*(?:이제\s*)?(?:끝|그만|멈|중지|종료|마치|stop)[a-z가-힣\s]{0,6}|(?:끝|그만|멈추|멈춰|중지|종료|마치)[a-z가-힣\s]{0,6}(?:녹화|기록)(?:요|해|해\s*줘)?|(?:stop|end|finish)\s+(?:the\s+)?recording(?:\s+please)?)$/i;
export const isStart = (text: string) => START_RE.test(core(text));
export const isStop = (text: string) => STOP_RE.test(core(text));
export const isControl = (text: string) => isStart(text) || isStop(text);

function write(e: Omit<RecEntry, "at"> & { at?: number }) {
  const entry = { at: Date.now(), ...e } as RecEntry;
  appendFileSync(join(rec.dir, "rec.jsonl"), JSON.stringify(entry) + "\n");
  if (entry.t === "start" || entry.t === "stop") return entry;
  rec.count++;
  boxSteps.push(boxStep(entry));
  notify();
  const el = (entry as any).el ?? {};
  emit({
    type: "show",
    view: "recStep",
    data: { n: rec.count, kind: entry.t, by: (entry as any).by, name: entry.t === "say" || entry.t === "aide" || entry.t === "aideTool" ? (entry as any).text : entry.t === "page" ? hostOf(String((entry as any).url)) : el.name || el.nameAttr || el.tag || "" },
  });
  return entry;
}
const hostOf = (u: string) => {
  try {
    const x = new URL(u);
    return x.host + x.pathname.replace(/\/$/, "");
  } catch {
    return u;
  }
};

/** One line of speech heard (only while recording). Excluding the words that turn recording on and off. */
export function note(text: string) {
  if (!rec.on || !text.trim() || isControl(text)) return;
  write({ t: "say", text: text.trim() });
}

function attach(id: string, wsUrl: string, url: string, isNew: boolean) {
  const ws = new WebSocket(wsUrl);
  const s: Sock = { ws, seq: 0 };
  socks.set(id, s);
  const call = (method: string, params: any = {}) => ws.send(JSON.stringify({ id: ++s.seq, method, params }));
  ws.onopen = () => {
    call("Runtime.enable");
    call("Page.enable");
    call("Runtime.addBinding", { name: BINDING });
    call("Page.addScriptToEvaluateOnNewDocument", { source: CAPTURE });
    call("Runtime.evaluate", { expression: CAPTURE });
    if (rec.on && isNew) write({ t: "page", url, tab: id, open: true }); // Only tabs newly opened during recording (excluding tabs that were already open)
  };
  ws.onmessage = (m) => {
    const r = JSON.parse(String(m.data));
    if (r.result?.identifier) s.script = r.result.identifier;
    if (!rec.on) return;
    if (r.method === "Runtime.bindingCalled" && r.params?.name === BINDING) {
      try {
        const o = JSON.parse(r.params.payload);
        if (o.t === "click" || o.t === "fill") write({ ...o, by: o.by === "user" && Date.now() - lastAideTool < 4000 ? "aide" : o.by, tab: id });
      } catch {}
    }
    if (r.method === "Page.frameNavigated" && !r.params?.frame?.parentId) {
      const u = String(r.params.frame.url);
      if (!SKIP(u)) write({ t: "page", url: u, tab: id });
    }
  };
  ws.onclose = () => socks.delete(id);
  ws.onerror = () => socks.delete(id);
}

async function sync(first = false) {
  let list;
  try {
    list = await targets();
  } catch {
    return; // If the automation Chrome is off, only the speech is written down
  }
  for (const t of list) if (!socks.has(t.id) && !SKIP(t.url)) attach(t.id, t.webSocketDebuggerUrl, t.url, !first);
}

export async function start(): Promise<{ id: string; dir: string }> {
  if (rec.on) return { id: rec.id, dir: rec.dir };
  const id = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  rec.dir = join(AIDE_HOME(), "recordings", id);
  mkdirSync(rec.dir, { recursive: true });
  Object.assign(rec, { on: true, id, started: Date.now(), count: 0 });
  boxSteps = [];
  write({ t: "start" });
  bus.on("event", onLive);
  notify();
  await sync(true);
  poll = setInterval(sync, 1500); // Attaches to new tabs too
  return { id, dir: rec.dir };
}

export function stop(): { id: string; dir: string; count: number; ms: number } | null {
  if (!rec.on) return null;
  write({ t: "stop", count: rec.count });
  rec.on = false;
  bus.off("event", onLive);
  notify();
  if (poll) clearInterval(poll), (poll = null);
  for (const s of socks.values()) {
    try {
      let n = 1000;
      const call = (method: string, params: any = {}) => s.ws.send(JSON.stringify({ id: ++n, method, params }));
      if (s.script) call("Page.removeScriptToEvaluateOnNewDocument", { identifier: s.script });
      call("Runtime.removeBinding", { name: BINDING });
      setTimeout(() => s.ws.close(), 300);
    } catch {}
  }
  socks.clear();
  return { id: rec.id, dir: rec.dir, count: rec.count, ms: Date.now() - rec.started };
}
