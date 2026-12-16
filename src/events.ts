// 동료가 지금 무엇을 하는지 알리는 이벤트 통로. 대시보드(실시간 화면)가 구독한다.
import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { settings } from "./settings.js";

export type LiveEvent = {
  at: number;
  type: "turn" | "heard" | "think" | "model" | "tool" | "result" | "say" | "stopped" | "done" | "error" | "show";
  view?: string; // show: 커맨드 센터에 띄울 화면 (brief, pack, verify, result, toast, close)
  data?: unknown; // show: 그 화면의 데이터
  text?: string; // 사람이 읽을 설명
  tool?: string;
  args?: any;
  ms?: number;
  tokens?: { input: number; output: number };
  shot?: string; // 스크린샷 id (/shot/<id>)
};

// 보관 개수는 설정(config/settings.json)에서 바꾼다: 대화 기록, 화면 캡처
const KEEP_EVENTS_MAX = () => settings().keepHistory;
const HISTORY = resolve("data/history.jsonl");

/** 폴더에서 가장 최근 keep개만 남기고 지운다 (match에 맞는 파일만) */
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
  lastShow: null as LiveEvent | null, // 커맨드 센터 탭이 늦게 열려도 마지막 화면을 받을 수 있게
};

export function emit(ev: Omit<LiveEvent, "at">) {
  const e = { at: Date.now(), ...ev } as LiveEvent;
  // show는 화면 지시: 파일 기록에는 남기지 않지만, 다시 연결한 화면이 놓친 걸 따라잡도록 실시간 목록(snapshot)에는 넣는다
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

// 대화 기록을 파일에 남겨 다시 켜도 보이게 한다. 파일이 길어지면 설정한 개수로 줄인다.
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

// 스크린샷을 파일로 남겨 대시보드에서 볼 수 있게 한다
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
