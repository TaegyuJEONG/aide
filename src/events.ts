// Event channel that reports what the coworker is doing now. The dashboard (live screen) subscribes to it.
import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { settings } from "./settings.js";

export type LiveEvent = {
  at: number;
  type: "turn" | "heard" | "think" | "model" | "tool" | "result" | "say" | "stopped" | "done" | "error" | "show";
  view?: string; // show: the screen to put up in the command center (brief, pack, verify, result, toast, close)
  data?: unknown; // show: the data for that screen
  text?: string; // Human-readable description
  tool?: string;
  args?: any;
  ms?: number;
  tokens?: { input: number; output: number };
  shot?: string; // Screenshot id (/shot/<id>)
};

// How many to keep is changed in the settings (config/settings.json): conversation history, screen captures
const KEEP_EVENTS_MAX = () => settings().keepHistory;
const HISTORY = resolve("data/history.jsonl");

/** Keep only the most recent `keep` files in the folder and delete the rest (only files that match `match`) */
export function keepNewest(dir: string, keep: number, match: (f: string) => boolean = () => true) {
  if (!existsSync(dir)) return;
  const files = readdirSync(dir)
    .filter(match)
    .map((f) => ({ f, t: statSync(resolve(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(keep)) {
    try {
      unlinkSync(resolve(dir, f));
    } catch {}
  }
}

export const bus = new EventEmitter();
bus.setMaxListeners(50);

export const live = {
  mode: "idle" as "idle" | "listening" | "thinking" | "tool" | "speaking",
  tool: null as string | null,
  events: loadHistory(),
  turn: { calls: 0, input: 0, output: 0, started: 0 },
  lastShow: null as LiveEvent | null, // So a command center tab opened late can still receive the last screen
};

export function emit(ev: Omit<LiveEvent, "at">) {
  const e = { at: Date.now(), ...ev } as LiveEvent;
  // show is a screen instruction: not kept in the file log, but put in the live list (snapshot) so a reconnected screen can catch up on what it missed
  if (e.type === "show") {
    live.lastShow = e.view === "close" ? null : e;
    live.events.push(e);
    if (live.events.length > KEEP_EVENTS_MAX()) live.events.splice(0, live.events.length - KEEP_EVENTS_MAX());
    bus.emit("event", e);
    return;
  }
  if (e.type === "turn") live.turn = { calls: 0, input: 0, output: 0, started: e.at };
  if (e.type === "model" && e.tokens) {
    live.turn.calls++;
    live.turn.input += e.tokens.input;
    live.turn.output += e.tokens.output;
  }
  if (e.type === "tool") (live.mode = "tool"), (live.tool = e.text ?? e.tool ?? null);
  if (e.type === "think") (live.mode = "thinking"), (live.tool = null);
  if (e.type === "say") live.mode = "speaking";
  if (e.type === "done" || e.type === "stopped" || e.type === "error") (live.mode = "idle"), (live.tool = null);
  live.events.push(e);
  if (live.events.length > KEEP_EVENTS_MAX()) live.events.splice(0, live.events.length - KEEP_EVENTS_MAX());
  saveHistory(e);
  bus.emit("event", e);
}

// Keep the conversation history in a file so it shows even after a restart. When the file gets long, trim it to the configured count.
function loadHistory(): LiveEvent[] {
  try {
    return readFileSync(HISTORY, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(-KEEP_EVENTS_MAX());
  } catch {
    return [];
  }
}
let appended = 0;
function saveHistory(e: LiveEvent) {
  if (e.type === "think") return;
  mkdirSync(resolve("data"), { recursive: true });
  appendFileSync(HISTORY, JSON.stringify(e) + "\n");
  if (++appended % 20 === 0) {
    const keep = live.events.filter((x) => x.type !== "think").slice(-KEEP_EVENTS_MAX());
    writeFileSync(HISTORY, keep.map((x) => JSON.stringify(x)).join("\n") + "\n");
  }
}

export function setMode(mode: typeof live.mode) {
  live.mode = mode;
  bus.emit("mode", mode);
}

// Keep screenshots as files so they can be viewed on the dashboard
const SHOTS = resolve("data/shots");
let shotSeq = 0;
export function saveShot(pngBase64: string): string {
  mkdirSync(SHOTS, { recursive: true });
  const id = `${Date.now()}-${shotSeq++}`;
  writeFileSync(resolve(SHOTS, `${id}.png`), Buffer.from(pngBase64, "base64"));
  keepNewest(SHOTS, settings().keepScreenshots, (f) => f.endsWith(".png"));
  return id;
}
/** A finished piece of work takes its screenshots with it (2026-11-25): delete the ones taken in [from, to). */
export function forgetShots(from: number, to: number): number {
  let n = 0;
  try {
    for (const f of readdirSync(SHOTS)) {
      const t = Number(/^(\d+)-\d+\.png$/.exec(f)?.[1]);
      if (t >= from && t < to) { unlinkSync(resolve(SHOTS, f)); n++; }
    }
  } catch {}
  return n;
}
export const shotPath = (id: string) => resolve(SHOTS, `${id.replace(/[^0-9-]/g, "")}.png`);
