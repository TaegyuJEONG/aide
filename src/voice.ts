// The colleague's voice: Supertonic (a local neural voice). Korean is F1, English is F4.
// tts/server.py is started once, and for each answer a WAV is made and played with afplay.
// If Supertonic cannot be used, the macOS voice (say) stands in.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { pronounce } from "./pronounce.js";
import { latin } from "./latin.js";
import { isEn } from "./lang.mjs";
import { mine, shipped, writeMine } from "./my-config.js";
import { baseSynthMs } from "./speech-plan.js";
import { VoiceLine } from "./voice-line.js";

const PY = resolve("tts/.venv/bin/python");
const OUT_DIR = resolve(process.env.HOME ?? "", "Library/Caches/aide/tts");

let server: ChildProcess | null = null;
let ready = false;
const waiting: ((r: any) => void)[] = [];

/** A real Korean sentence, not an English one with a Korean name or word in it */
const mostlyKorean = (text: string) => { const ko = text.match(/[가-힣]/g)?.length ?? 0; return ko >= 6 && ko > 2 * (text.match(/[A-Za-z]/g)?.length ?? 0); };
/** The voice and its language. In English it is English for every sentence, whatever letters are in it: the one exception is
 *  `korean` (the user asked in Korean what something means) with an answer that is itself Korean. In Korean: Korean if any
 *  Hangul is mixed in, otherwise English. */
export const langOf = (text: string, korean = false) => (isEn() ? (korean && mostlyKorean(text) ? "ko" : "en") : /[가-힣]/.test(text) ? "ko" : "en");
/** What the voice is given: the English voice gets Latin letters only (src/latin.ts); the screen keeps the text as written */
export const sounded = (text: string, lang: string) => (isEn() && lang === "en" ? latin(text) : pronounce(text));

export function startVoice(onLog: (s: string) => void = () => {}) {
  if (process.env.VS_MUTE || !existsSync(PY)) {
    onLog(`Voice: macOS say (no Supertonic: ${PY})`);
    return;
  }
  rmSync(OUT_DIR, { recursive: true, force: true }); // Clean up voice files piled up from before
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
      onLog(`Voice: Supertonic (Korean ${msg.voices.ko}, English ${msg.voices.en})`);
      for (const w of readyWaiters.splice(0)) w();
    } else waiting.shift()?.(msg);
  });
  server.on("exit", () => {
    ready = false;
    server = null;
    for (const w of readyWaiters.splice(0)) w(); // Speech that was waiting goes to say
  });
  process.on("exit", () => server?.kill());
}

// Speaking speed (playback rate, like YouTube). Changed with the speed button in the Aide box and saved in ~/.aide/config/voice.json (default: config/voice.json). Applies from the next sentence.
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
// The speed is already built into the file tts/server.py makes (the model goes only up to 1.05x; above that, ffmpeg atempo).
// 2026-12-02: the model at 1.3x broke short sentences ("지원할까요?" → "지원할", "Shall I apply?" cut off to "apply"), and afplay -r is not used because it cannot be measured.
export function setSpeed(v: number) {
  speed = Math.min(2.5, Math.max(0.8, Math.round(v * 10) / 10));
  try { writeMine("voice.json", { speed }); } catch {}
  return speed;
}

let seq = 0;
type Wav = { out: string; speechMs: number };
// Speech that arrives while the voice server is loading the model (a few seconds after startup) is not handed to macOS say but waits until it is ready (2026-12-07:
// right after a restart, "끝난 일이 3개 있어요…" ("There are 3 finished tasks…") came out before the server was ready and was heard in the Mac's default voice). say stands in only when the server has died or
// is not ready within READY_WAIT.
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
// How slow synthesis has been lately (2026-12-08): how many times the measured estimate (src/speech-plan.ts baseSynthMs) it took, weighted toward recent sentences.
// When the computer was busy with other work, the same sentence took more than 2 times as long: when splitting an answer into pieces, cut this much shorter so there are no gaps between pieces.
let load = 1.5;
export const synthLoad = () => Math.min(2.5, Math.max(1.2, load));
export function synth(text: string, lang: string): Promise<Wav | null> {
  if (server && !ready) return whenReady().then((ok) => (ok ? synth(text, lang) : null));
  if (!server || !ready) return Promise.resolve(null);
  const out = resolve(OUT_DIR, `say-${Date.now()}-${seq++}.wav`);
  return new Promise((res) => {
    waiting.push((m) => {
      if (m.ok && Number(m.ms) > 0) load = load * 0.7 + (Number(m.ms) / baseSynthMs(text)) * 0.3;
      res(m.ok ? { out: m.out, speechMs: Number(m.speech_ms) || 0 } : null);
    });
    server!.stdin!.write(JSON.stringify({ text: sounded(text, lang), lang, out, speed }) + "\n"); // Changes only the text used for sound (src/pronounce.ts, src/latin.ts)
  });
}

// A queue per sentence: as soon as a sentence arrives, start making its audio (ahead of time), and play them in order, in a single line.
// Eyes before ears (2026-12-03, reason: get the screen right first, then speak. Eyes first, ears next):
// the first sentence of an utterance is sent to the box first (onStart), and the sound plays after LEAD. Following sentences are announced at the moment their sound starts.
// The start time the box receives (startAt) must be the time the sound is actually played, not a prediction (2026-12-03: predicting it was off by 0.5–1.3 s per sentence).
// The voice goes out in a single line only (2026-12-09, two sentences sounded at once): queue them in the one and only player (tts/player.swift),
// and only when it is not available, launch afplay one at a time. Rules and reasons: src/voice-line.ts
const LEAD = 450;
let onStart: ((text: string, speechMs: number, startAt: number) => void) | null = null;
/** Called when the sound of one sentence starts (for the first sentence, LEAD earlier than that). speechMs: how long the speech of that sentence lasts (0 if unknown), startAt: the time the sound starts (epoch ms) */
export function onSentenceStart(cb: (text: string, speechMs: number, startAt: number) => void) {
  onStart = cb;
}

// The one and only player: built once at startup and kept in the cache (rebuilt if the source changes), and launched once. If it dies, use afplay from the next sentence on.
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
    p.stdin!.on("error", () => {}); // A line written to a dead player (EPIPE): exit handles the cleanup
    p.on("error", () => {});
    createInterface({ input: p.stdout! }).on("line", (l) => {
      let m: any;
      try { m = JSON.parse(l); } catch { return; }
      if (m.ready) { playerReady = true; onLog("Voice player: the one and only player (tts/player.swift)"); }
      else if (m.start !== undefined) line.started(Number(m.start), Number(m.at) || Date.now());
      else if (m.end !== undefined) line.ended(Number(m.end));
      else if (m.error !== undefined) { console.log(`  (The voice player couldn't play one sentence: ${m.why})`); line.ended(Number(m.error)); }
    });
    p.on("exit", () => {
      if (player !== p) return;
      player = null;
      playerReady = false;
      console.log("  (The voice player stopped: from the next sentence on, playing one at a time with afplay)");
      line.lost();
    });
  };
  if (existsSync(bin)) return run();
  // without developer tools, calling swiftc makes macOS ask to install them
  if (spawnSync("xcode-select", ["-p"], { stdio: "ignore" }).status !== 0) return onLog("Couldn't build the voice player (no swiftc): playing one at a time with afplay");
  const c = spawn("swiftc", ["-O", "-swift-version", "5", "-o", bin, PLAYER_SRC], { stdio: "ignore" });
  c.on("exit", (code) => (code === 0 && existsSync(bin) ? run() : onLog(`Voice player build failed (exit ${code}): playing one at a time with afplay`)));
  c.on("error", () => onLog("Couldn't build the voice player (no swiftc): playing one at a time with afplay"));
}
process.on("exit", () => player?.kill());

// Voice timing log (2026-12-10, reason: the records could not tell apart dropouts from a slow first sound): write one line each to coworker.log for the time until the first sound of an utterance,
// and for any chunk that started after a gap of more than 0.3 s following the end of the previous chunk. Preparation is from when that chunk was put in the queue until its audio file is completely made (including time spent waiting for the previous chunk's synthesis).
let saidFrom = 0, prevEnd = 0;
const madeMs = new Map<string, number>();
function timing(text: string, speechMs: number, at: number) {
  const made = madeMs.get(text);
  madeMs.delete(text);
  if (saidFrom) console.log(`  (voice first sound: ${at - saidFrom}ms · prep ${made ?? "?"}ms · "${text.slice(0, 24)}")`);
  else if (prevEnd && at - prevEnd > 300) console.log(`  (voice gap: ${at - prevEnd}ms · prep ${made ?? "?"}ms · "${text.slice(0, 24)}")`);
  saidFrom = 0;
  prevEnd = at + speechMs;
}

let seqId = 0;
const line = new VoiceLine({
  player: () => (player && playerReady ? { play: (id, path) => player!.stdin!.write(JSON.stringify({ op: "play", id, path }) + "\n"), stop: () => player?.stdin!.write(`{"op":"stop"}\n`) } : null),
  solo: (item, got) => {
    const lang = langOf(item.text, koreanSaid.has(item.text));
    const p = got
      ? spawn("afplay", [got.out])
      : spawn("say", ["-v", lang === "ko" ? "Yuna (Premium)" : "Samantha", "-r", String(Math.round(185 * speed)), sounded(item.text, lang)]);
    const startedAt = Date.now();
    const done = new Promise<void>((res) => {
      p.on("exit", (code, signal) => {
        // speech cut short (2026-11-27, "it cuts off while talking"): who stopped it and how far it got, for the next time it happens
        if (signal || code) console.log(`  (voice cut off: ${signal ?? `exit ${code}`} · after ${Date.now() - startedAt}ms · "${item.text.slice(0, 40)}")`);
        res();
      });
      p.on("error", () => res());
    });
    return { done, kill: () => p.kill() };
  },
  onStart: (text, ms, at) => { timing(text, ms, at); onStart?.(text, ms, at); },
  // Voice files are temporary files for playback, so they are deleted once played (the conversation remains as text)
  drop: (path) => { try { unlinkSync(path); } catch {} },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
}, LEAD);

/** Puts one sentence in the queue. Does not cut off the previous speech; speaks after it. */
const koreanSaid = new Set<string>();
export function enqueue(text: string, o: { korean?: boolean } = {}) {
  const clean = text.replace(/[*_`#]/g, "").trim();
  if (!clean) return;
  if (o.korean) koreanSaid.add(clean); else koreanSaid.delete(clean);
  const lang = langOf(clean, o.korean);
  const first = !line.speaking();
  if (first) { saidFrom = Date.now(); prevEnd = 0; }
  const t0 = Date.now();
  const wav = synth(clean, lang);
  void wav.then(() => { madeMs.set(clean, Date.now() - t0); if (madeMs.size > 50) madeMs.delete(madeMs.keys().next().value!); });
  line.push({ id: ++seqId, text: clean, wav, first });
}

/** Called once when the whole queue has been spoken */
export function whenIdle(cb: () => void) {
  line.whenIdle(cb);
}

/** Speak (the whole text at once). Cuts off the previous speech. */
export function speak(text: string, onDone: () => void) {
  stop();
  enqueue(text);
  whenIdle(onDone);
}

export function stop() {
  if (line.speaking()) console.log(`  (voice stop requested: ${String(new Error().stack ?? "").split("\n").slice(2, 5).map((x) => x.trim().replace(/^at /, "")).join(" ← ")})`);
  line.stop();
}

export const isSpeaking = () => line.speaking();
