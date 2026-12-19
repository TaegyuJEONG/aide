// 동료의 목소리: Supertonic(로컬 신경망 음성). 한국어는 F1, 영어는 F4.
// tts/server.py를 한 번 띄워두고 대답마다 WAV를 만들어 afplay로 재생한다.
// Supertonic을 쓸 수 없으면 macOS 음성(say)으로 대신한다.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { pronounce } from "./pronounce.js";
import { mine, shipped, writeMine } from "./my-config.js";
import { baseSynthMs } from "./speech-plan.js";
import { VoiceLine } from "./voice-line.js";

const PY = resolve("tts/.venv/bin/python");
const OUT_DIR = resolve(process.env.HOME ?? "", "Library/Caches/aide/tts");

let server: ChildProcess | null = null;
let ready = false;
const waiting: ((r: any) => void)[] = [];

/** 한글이 섞여 있으면 한국어, 아니면 영어 */
export const langOf = (text: string) => (/[가-힣]/.test(text) ? "ko" : "en");

export function startVoice(onLog: (s: string) => void = () => {}) {
  if (process.env.VS_MUTE || !existsSync(PY)) {
    onLog(`목소리: macOS say (Supertonic 없음: ${PY})`);
    return;
  }
  rmSync(OUT_DIR, { recursive: true, force: true }); // 예전에 쌓인 목소리 파일 정리
  mkdirSync(OUT_DIR, { recursive: true });
  startPlayer(onLog);
  server = spawn(PY, [resolve("tts/server.py")], { stdio: ["pipe", "pipe", "ignore"] });
  createInterface({ input: server.stdout! }).on("line", (line) => {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ready) {
      ready = true;
      onLog(`목소리: Supertonic (한국어 ${msg.voices.ko}, 영어 ${msg.voices.en})`);
      for (const w of readyWaiters.splice(0)) w();
    } else waiting.shift()?.(msg);
  });
  server.on("exit", () => {
    ready = false;
    server = null;
    for (const w of readyWaiters.splice(0)) w(); // 기다리던 말은 say로
  });
  process.on("exit", () => server?.kill());
}

// 말 속도 (유튜브처럼 배속). 에이드 상자의 배속 버튼으로 바꾸고 ~/.aide/config/voice.json에 남긴다 (기본값: config/voice.json). 다음 문장부터 적용.
export const SPEEDS = [1.0, 1.2, 1.4, 1.6, 1.8, 2.0];
let speed = (() => {
  for (const file of [mine("voice.json"), shipped("voice.json")]) {
    try {
      const v = Number(JSON.parse(readFileSync(file, "utf8")).speed);
      if (v) return v;
    } catch {}
  }
  return Number(process.env.VS_VOICE_SPEED) || 1.0;
})();
export const getSpeed = () => speed;
// 배속은 tts/server.py가 만든 파일에 이미 들어 있다 (모델은 1.05배까지만, 그 위는 ffmpeg atempo).
// 2026-12-02: 모델 1.3배는 짧은 문장을 깨뜨렸고("지원할까요?" → "지원할"), afplay -r은 잴 수 없어서 쓰지 않는다.
export function setSpeed(v: number) {
  speed = Math.min(2.5, Math.max(0.8, Math.round(v * 10) / 10));
  try { writeMine("voice.json", { speed }); } catch {}
  return speed;
}

let seq = 0;
type Wav = { out: string; speechMs: number };
// 목소리 서버가 모델을 올리는 동안(켜진 뒤 몇 초) 온 말은 macOS say로 넘기지 않고 준비될 때까지 기다린다 (2026-12-07:
// 다시 켜진 직후 "끝난 일이 3개 있어요…"가 서버 준비 전에 나와 맥 기본 음성으로 들렸다). 서버가 죽었거나 READY_WAIT 안에
// 준비되지 않을 때만 say로 대신한다.
const READY_WAIT = 20_000;
let readyWaiters: (() => void)[] = [];
function whenReady(): Promise<boolean> {
  if (ready) return Promise.resolve(true);
  if (!server) return Promise.resolve(false);
  return new Promise((res) => {
    const done = () => { clearTimeout(t); res(ready); };
    const t = setTimeout(() => { readyWaiters = readyWaiters.filter((w) => w !== done); res(false); }, READY_WAIT);
    readyWaiters.push(done);
  });
}
// 합성이 요즘 얼마나 느린가 (2026-12-08): 실측 어림(src/speech-plan.ts baseSynthMs)의 몇 배 걸렸는지, 최근 문장 쪽에 무게를 둔다.
// 다른 일로 컴퓨터가 바쁘면 같은 문장이 2배 넘게 걸렸다: 대답을 조각낼 때 이만큼 더 짧게 끊어 조각 사이가 비지 않게 한다.
let load = 1.5;
export const synthLoad = () => Math.min(2.5, Math.max(1.2, load));
function synth(text: string, lang: string): Promise<Wav | null> {
  if (server && !ready) return whenReady().then((ok) => (ok ? synth(text, lang) : null));
  if (!server || !ready) return Promise.resolve(null);
  const out = resolve(OUT_DIR, `say-${Date.now()}-${seq++}.wav`);
  return new Promise((res) => {
    waiting.push((m) => {
      if (m.ok && Number(m.ms) > 0) load = load * 0.7 + (Number(m.ms) / baseSynthMs(text)) * 0.3;
      res(m.ok ? { out: m.out, speechMs: Number(m.speech_ms) || 0 } : null);
    });
    server!.stdin!.write(JSON.stringify({ text: pronounce(text), lang, out, speed }) + "\n"); // 소리용 글자만 바꾼다 (src/pronounce.ts)
  });
}

// 문장 단위 대기열: 문장이 들어오는 즉시 음성을 만들기 시작하고(미리 만들기), 순서대로 한 줄로만 튼다.
// 눈이 귀보다 먼저 (2026-12-03, 이유: 화면을 먼저 맞추고 말한다. 눈이 먼저, 귀가 다음):
// 말의 첫 문장은 상자에 먼저 보내고(onStart), LEAD 뒤에 소리를 낸다. 이어지는 문장은 소리가 시작하는 그때 알린다.
// 상자가 받는 시작 시각(startAt)은 예측이 아니라 실제로 소리를 트는 시각이어야 한다 (2026-12-03: 예측했더니 문장마다 0.5~1.3초 어긋났다).
// 목소리는 한 줄로만 나간다 (2026-12-09, 두 문장이 동시에 났다): 하나뿐인 재생기(tts/player.swift)에 줄 세우고,
// 그것이 없을 때만 afplay를 한 번에 하나씩 띄운다. 규칙과 까닭: src/voice-line.ts
const LEAD = 450;
let onStart: ((text: string, speechMs: number, startAt: number) => void) | null = null;
/** 문장 하나의 소리가 시작될 때(첫 문장은 그보다 LEAD 먼저) 불린다. speechMs: 그 문장의 말소리가 이어지는 시간 (모르면 0), startAt: 소리가 시작하는 시각 (epoch ms) */
export function onSentenceStart(cb: (text: string, speechMs: number, startAt: number) => void) {
  onStart = cb;
}

// 하나뿐인 재생기: 켤 때 한 번 빌드해 캐시에 두고(소스가 바뀌면 다시), 한 번 띄워 둔다. 죽으면 다음 문장부터 afplay로.
const PLAYER_SRC = resolve("tts/player.swift");
let player: ChildProcess | null = null;
let playerReady = false;
function startPlayer(onLog: (s: string) => void) {
  if (!existsSync(PLAYER_SRC)) return;
  const hash = createHash("sha1").update(readFileSync(PLAYER_SRC)).digest("hex").slice(0, 10);
  // the downloaded Aide carries the player already built (scripts/release/build.mjs)
  const shipped = resolve("tts/player");
  const bin = existsSync(shipped) ? shipped : resolve(OUT_DIR, "..", `player-${hash}`);
  const run = () => {
    const p = spawn(bin, [], { stdio: ["pipe", "pipe", "ignore"] });
    player = p;
    p.stdin!.on("error", () => {}); // 죽은 재생기에 쓴 줄 (EPIPE): exit가 뒤처리한다
    p.on("error", () => {});
    createInterface({ input: p.stdout! }).on("line", (l) => {
      let m: any;
      try { m = JSON.parse(l); } catch { return; }
      if (m.ready) { playerReady = true; onLog("목소리 재생기: 하나뿐인 재생기 (tts/player.swift)"); }
      else if (m.start !== undefined) line.started(Number(m.start), Number(m.at) || Date.now());
      else if (m.end !== undefined) line.ended(Number(m.end));
      else if (m.error !== undefined) { console.log(`  (목소리 재생기가 문장 하나를 못 틀었어요: ${m.why})`); line.ended(Number(m.error)); }
    });
    p.on("exit", () => {
      if (player !== p) return;
      player = null;
      playerReady = false;
      console.log("  (목소리 재생기가 멈췄어요: 다음 문장부터 afplay로 하나씩)");
      line.lost();
    });
  };
  if (existsSync(bin)) return run();
  // without developer tools, calling swiftc makes macOS ask to install them
  if (spawnSync("xcode-select", ["-p"], { stdio: "ignore" }).status !== 0) return onLog("목소리 재생기 빌드 못 함 (swiftc 없음): afplay로 하나씩");
  const c = spawn("swiftc", ["-O", "-swift-version", "5", "-o", bin, PLAYER_SRC], { stdio: "ignore" });
  c.on("exit", (code) => (code === 0 && existsSync(bin) ? run() : onLog(`목소리 재생기 빌드 실패 (exit ${code}): afplay로 하나씩`)));
  c.on("error", () => onLog("목소리 재생기 빌드 못 함 (swiftc 없음): afplay로 하나씩"));
}
process.on("exit", () => player?.kill());

// 목소리 시간 기록 (2026-12-10, 이유: 끊김과 느린 첫 소리를 기록으로 나눠 볼 수 없었다): 말의 첫 소리까지 걸린 시간과,
// 앞 조각이 끝난 뒤 0.3초 넘게 비고 시작한 조각을 coworker.log에 한 줄씩 남긴다. 준비는 그 조각을 줄에 넣은 때부터 소리 파일이 다 만들어질 때까지다 (앞 조각 합성을 기다린 시간 포함).
let saidFrom = 0, prevEnd = 0;
const madeMs = new Map<string, number>();
function timing(text: string, speechMs: number, at: number) {
  const made = madeMs.get(text);
  madeMs.delete(text);
  if (saidFrom) console.log(`  (목소리 첫 소리: ${at - saidFrom}ms · 준비 ${made ?? "?"}ms · "${text.slice(0, 24)}")`);
  else if (prevEnd && at - prevEnd > 300) console.log(`  (목소리 빔: ${at - prevEnd}ms · 준비 ${made ?? "?"}ms · "${text.slice(0, 24)}")`);
  saidFrom = 0;
  prevEnd = at + speechMs;
}

let seqId = 0;
const line = new VoiceLine({
  player: () => (player && playerReady ? { play: (id, path) => player!.stdin!.write(JSON.stringify({ op: "play", id, path }) + "\n"), stop: () => player?.stdin!.write(`{"op":"stop"}\n`) } : null),
  solo: (item, got) => {
    const lang = langOf(item.text);
    const p = got
      ? spawn("afplay", [got.out])
      : spawn("say", ["-v", lang === "ko" ? "Yuna (Premium)" : "Samantha", "-r", String(Math.round(185 * speed)), item.text]);
    const startedAt = Date.now();
    const done = new Promise<void>((res) => {
      p.on("exit", (code, signal) => {
        // speech cut short (2026-11-27, "말하다가 끊겨"): who stopped it and how far it got, for the next time it happens
        if (signal || code) console.log(`  (목소리 끊김: ${signal ?? `exit ${code}`} · ${Date.now() - startedAt}ms 만에 · "${item.text.slice(0, 40)}")`);
        res();
      });
      p.on("error", () => res());
    });
    return { done, kill: () => p.kill() };
  },
  onStart: (text, ms, at) => { timing(text, ms, at); onStart?.(text, ms, at); },
  // 목소리 파일은 재생용 임시 파일이라 다 틀면 지운다 (대화는 텍스트로 남아 있다)
  drop: (path) => { try { unlinkSync(path); } catch {} },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
}, LEAD);

/** 문장 하나를 대기열에 넣는다. 이전 말을 끊지 않고 이어서 말한다. */
export function enqueue(text: string) {
  const clean = text.replace(/[*_`#]/g, "").trim();
  if (!clean) return;
  const lang = langOf(clean);
  const first = !line.speaking();
  if (first) { saidFrom = Date.now(); prevEnd = 0; }
  const t0 = Date.now();
  const wav = synth(clean, lang);
  void wav.then(() => { madeMs.set(clean, Date.now() - t0); if (madeMs.size > 50) madeMs.delete(madeMs.keys().next().value!); });
  line.push({ id: ++seqId, text: clean, wav, first });
}

/** 대기열을 다 말하면 한 번 불린다 */
export function whenIdle(cb: () => void) {
  line.whenIdle(cb);
}

/** 말하기 (전체를 한 번에). 이전 말은 끊는다. */
export function speak(text: string, onDone: () => void) {
  stop();
  enqueue(text);
  whenIdle(onDone);
}

export function stop() {
  if (line.speaking()) console.log(`  (목소리 멈춤 요청: ${String(new Error().stack ?? "").split("\n").slice(2, 5).map((x) => x.trim().replace(/^at /, "")).join(" ← ")})`);
  line.stop();
}

export const isSpeaking = () => line.speaking();
