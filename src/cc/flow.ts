// Flow record (D40, 2026-12-07, reason: agreed to the proposal): what happened in one piece of work, in time order, in
// that work's past-conversation folder: <me>/sessions/<MM-DD>-<id8>/flow.jsonl. Words heard and said, chips, tools, how
// long they took and the tokens. data/history.jsonl keeps only the newest events (config keepHistory), so by the time a
// work closes its start may be gone: nothing is copied at the close, each event is written as it happens.
//   - no screen photos; a large result keeps its beginning only; text that looks like a password or a token is masked
//   - a local file. Only while a work has no conversation copy yet, read_session and recall read what was said in it
//     (v2/context.ts: the heard, say and role lines)
//   - it sits in the same folder as the conversation's copy: whatever deletes that folder deletes this with it
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { bus } from "../events.js";

export const FILE = "flow.jsonl";
/** the beginning of a long text that is kept */
export const HEAD = 2000;
/** events waiting for a work to be open (the words that open one are heard before its session starts) */
const WAITING_MAX = 200;
/** screen instructions, photos, "still thinking", and the second copy of the heard words */
const SKIP = new Set(["think", "show", "shot", "turn"]);

const HIDDEN = "•••";
const SECRET_KEY = /^(password|passwd|pwd|secret|client_secret|token|access_?token|refresh_?token|api_?key|authorization|cookie|set-cookie|li_at)$/i;
const SECRETS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  [/(sk-ant-[\w-]{8,}|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_\w{20,}|\bAIza[\w-]{30,}|\bxox[baprs]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}|\bAQED[\w-]{30,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,})/g, HIDDEN],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, `$1 ${HIDDEN}`],
  [/(:\/\/[^\s/:@"']+:)[^\s/@"']+@/g, `$1${HIDDEN}@`],
  // name = value, "name": "value", NAME_TOKEN=value, ?token=value
  [/((?:password|passwd|pwd|secret|token|api[_-]?key|li_at|cookie|authorization)[\w-]*\\?["']?\s*[:=]\s*\\?["']?)(?!•)(?!\s*[{[])[^\s"'\\,;&}{]{3,}/gi, `$1${HIDDEN}`],
  // said or typed in Korean: "비밀번호는 abc123" ("the password is abc123")
  [/((?:비밀번호|비번|암호|패스워드)(?:는|은|가|이|를|을)?\s*[:=]?\s*["']?)[A-Za-z0-9!@#$%^&*()_+\-=.?]{4,}/g, `$1${HIDDEN}`],
];
export function mask(text: string): string {
  let t = SECRETS.reduce((s, [rx, to]) => s.replace(rx, to), text);
  // a hand typing into a password field: the value is the last quoted word of that command
  t = t.replace(/^(.*\b(?:fill|type)\b.*(?:password|passwd|비밀번호|암호).*?\s)(["'])(?:(?!\2).)+\2\s*$/gim, `$1$2${HIDDEN}$2`);
  return t;
}

/** An event's value as it is kept: strings masked and cut to their beginning, picture or file data left out. */
function keep(v: any, key = ""): any {
  if (typeof v === "string") {
    if (key && SECRET_KEY.test(key)) return HIDDEN;
    // base64: one unbroken run with capitals, small letters and digits in it
    if (/^data:[\w/+.-]+;base64,/.test(v) || (/^[A-Za-z0-9+/=\r\n]{800,}$/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v))) return "[image/file data omitted]";
    // masked before it is cut: a secret across the cut must not stay half
    const m = mask(v);
    return m.length > HEAD ? `${m.slice(0, HEAD)}… (${v.length} chars total)` : m;
  }
  if (Array.isArray(v)) return v.map((x) => keep(x));
  if (v && typeof v === "object") {
    if (v.type === "image" || v.source?.type === "base64") return "[image/file data omitted]";
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, keep(x, k)]));
  }
  return v;
}

let current: string | null = null; // the open work's folder
let during_: string | null = null; // an event of one work's own session is being handled
let waiting: string[] = [];
const started = new Map<string, number>(); // tool call id → when it started

function write(dir: string, lines: string[]) {
  try { mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, FILE), lines.join("")); } catch {} // a log must never stop a turn
}

export function add(ev: any, dir?: string) {
  try {
    if (!ev?.type || SKIP.has(ev.type)) return;
    // what the box needs and the record does not: the icon, the command's second and third copy
    const { at = Date.now(), icon, detail, code, turn, ...rest } = ev;
    if (ev.type === "tool" && ev.id) started.set(ev.id, at);
    if (ev.type === "tool_out" && started.has(ev.id)) { rest.ms = at - started.get(ev.id)!; started.delete(ev.id); }
    const line = JSON.stringify({ at: new Date(at).toISOString(), ...keep(rest) }) + "\n";
    const to = dir ?? during_ ?? current;
    if (to) return write(to, [line]);
    waiting.push(line);
    if (waiting.length > WAITING_MAX) waiting.splice(0, waiting.length - WAITING_MAX);
  } catch {}
}

/** This work is open now: what happens goes to its folder, and what waited for a work goes first. */
export function open(dir: string) {
  current = dir;
  if (waiting.length) write(dir, waiting.splice(0));
}
export function close(dir: string) { if (current === dir) current = null; }
/** Everything emitted while `fn` handles this work's own session belongs to it, also after another work opened. */
export function during<T>(dir: string, fn: () => T): T {
  const was = during_;
  during_ = dir;
  try { return fn(); } finally { during_ = was; }
}

bus.on("event", (e: any) => add(e));
