// The colleague's voice: Supertonic (a local neural voice). Korean is F1, English is F4.
// tts/server.py is started once, and for each answer a WAV is made and played with afplay.
// If Supertonic cannot be used, the macOS voice (say) stands in.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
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
/** Lines made ahead (prepare below): kept on disk over restarts */
const LINES_DIR = resolve(OUT_DIR, "..", "voice-lines");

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
export const sounded = (text: string, lang: string) => {
  const t = isEn() && lang === "en" ? latin(text) : pronounce(text);
  return lang === "en" ? english(t) : t;
};
/** Names the English voice reads wrong, respelled for the ear only: "Aide" came out as "A-I-de" (2026-12-28). It is the
 *  English word "aid". */
const english = (t: string) => t.replace(/\b([Aa])ide\b/g, "$1id").replace(/\bAIDE\b/g, "Aid");

export function startVoice(onLog: (s: string) => void = () => {}) {
  if (process.env.VS_MUTE || !existsSync(PY)) {
    onLog(`Voice: macOS say (no Supertonic: ${PY})`);
    return;
  }
  rmSync(OUT_DIR, { recursive: true, force: true }); // Clean up voice files piled up from before
  mkdirSync(OUT_DIR, { recursive: true });
  readLines();
  startPlayer(onLog);
  // Two threads for the model, not one per core: its threads spin, and on a busy Mac eight of them took 3 to 5 times as long
  // as two (2026-12-28: median 2.9 to 5 s against 1.2 to 1.7 s a sentence; on a quiet Mac they are about the same)
  server = spawn(PY, [resolve("tts/server.py")], { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, SUPERTONIC_INTRA_OP_THREADS: process.env.SUPERTONIC_INTRA_OP_THREADS ?? "2" } });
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
    for (const j of [...(flying ? [flying] : []), ...jobs]) for (const w of j.waits.splice(0)) w(null); // and so does what waited to be made
    jobs = []; flying = null; waiting.length = 0;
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
// The model makes one sentence at a time, so the waiting ones are kept here, not in its input: what is to be said now goes
// before what is only made ahead, and Pause, Back or Stop can take back what has not been made (2026-12-28: every sentence
// of a cut line was still made, and the next line waited behind them).
type Job = { key: string; text: string; lang: string; speed: number; /** someone waits to say it */ urgent: boolean; /** made ahead: kept on disk */ keep: boolean; waits: ((w: Wav | null) => void)[] };
let jobs: Job[] = [], flying: Job | null = null, stops = 0;
const made = new Map<string, Wav>();
let engine = "";
/** What a sound file depends on: the server's own code, the voices, the speed and the words given to the model */
function keyOf(text: string, lang: string) {
  engine ||= existsSync(resolve("tts/server.py")) ? readFileSync(resolve("tts/server.py"), "utf8") : " ";
  return createHash("sha1").update([engine, process.env.VS_VOICE_EN, process.env.VS_VOICE_KO, speed, lang, sounded(text, lang)].join("|")).digest("hex");
}
function readLines() {
  mkdirSync(LINES_DIR, { recursive: true });
  made.clear();
  for (const f of readdirSync(LINES_DIR)) {
    const out = resolve(LINES_DIR, f), m = f.match(/^([0-9a-f]{40})-(\d+)\.wav$/);
    try {
      if (!m || Date.now() - statSync(out).mtimeMs > 14 * 86_400_000) rmSync(out, { force: true }); // not used for two weeks
      else made.set(m[1], { out, speechMs: Number(m[2]) });
    } catch {}
  }
}
function ready_(key: string): Wav | null {
  const w = made.get(key);
  if (!w) return null;
  try { utimesSync(w.out, new Date(), new Date()); return w; } catch { made.delete(key); return null; }
}
function pump() {
  if (flying || !server || !ready) return;
  const i = Math.max(0, jobs.findIndex((j) => j.urgent));
  const job = jobs.splice(i, 1)[0];
  if (!job) return;
  flying = job;
  const out = resolve(OUT_DIR, `say-${Date.now()}-${seq++}.wav`);
  waiting.push((m) => {
    flying = null;
    if (m.ok && Number(m.ms) > 0) load = load * 0.7 + (Number(m.ms) / baseSynthMs(job.text)) * 0.3;
    let got: Wav | null = m.ok ? { out: m.out, speechMs: Number(m.speech_ms) || 0 } : null;
    if (got && job.keep) {
      const kept = resolve(LINES_DIR, `${job.key}-${got.speechMs}.wav`);
      try { renameSync(got.out, kept); got = { ...got, out: kept }; made.set(job.key, got); } catch {}
    }
    if (got && !job.keep && !job.waits.length) { try { unlinkSync(got.out); } catch {} } // taken back while it was made
    for (const w of job.waits) w(got);
    pump();
  });
  server.stdin!.write(JSON.stringify({ text: sounded(job.text, job.lang), lang: job.lang, out, speed: job.speed }) + "\n"); // Changes only the text used for sound (src/pronounce.ts, src/latin.ts)
}
export function synth(text: string, lang: string): Promise<Wav | null> {
  if (server && !ready) { const at = stops; return whenReady().then((ok) => (ok && at === stops ? synth(text, lang) : null)); }
  if (!server || !ready) return Promise.resolve(null);
  const key = keyOf(text, lang), have = ready_(key);
  if (have) return Promise.resolve(have);
  return new Promise((res) => {
    // only a file that is kept can serve two askers: any other one is deleted once it has played
    let job = [flying, ...jobs].find((j) => j?.key === key && j.keep);
    if (!job) jobs.push((job = { key, text, lang, speed, urgent: true, keep: false, waits: [] }));
    job.urgent = true;
    job.waits.push(res);
    pump();
  });
}

/** Makes the sound of sentences that will be said, ahead of time, in this order, behind whatever is being said. The list
 *  takes the place of the one before it. Nothing is played: synth() finds the file when the sentence is said. */
export function prepare(texts: string[]) {
  if (!server) return;
  if (!ready) { void whenReady().then((ok) => ok && prepare(texts)); return; }
  jobs = jobs.filter((j) => j.urgent);
  for (const t of texts) {
    const text = t.replace(/[*_`#]/g, "").trim();
    if (!text) continue;
    const lang = langOf(text), key = keyOf(text, lang);
    if (ready_(key)) continue;
    const job = flying?.key === key ? flying : jobs.find((j) => j.key === key);
    if (job) job.keep = true;
    else jobs.push({ key, text, lang, speed, urgent: false, keep: true, waits: [] });
  }
  pump();
}

/** Stop: what waited to be said and is not made yet is not made for that any more */
function takeBack() {
  stops++;
  for (const j of [...jobs, ...(flying ? [flying] : [])]) {
    if (!j.urgent) continue;
    j.urgent = false;
    for (const w of j.waits.splice(0)) w(null);
  }
  jobs = jobs.filter((j) => j.keep);
}

// A queue per sentence: as soon as a sentence arrives, start making its audio (ahead of time), and play them in order, in a single line.
// Eyes before ears (2026-12-03, reason: get the screen right first, then speak. Eyes first, ears next):
// the first sentence of an utterance is sent to the box first (onStart), and the sound plays after LEAD. Following sentences are announced at the moment their sound starts.
// The start time the box receives (startAt) must be the time the sound is actually played, not a prediction (2026-12-03: predicting it was off by 0.5–1.3 s per sentence).
// The voice goes out in a single line only (2026-12-09, two sentences sounded at once): queue them in the one and only player (tts/player.swift),
// and only when it is not available, launch afplay one at a time. Rules and reasons: src/voice-line.ts
const LEAD = 450;
/** The first run's lines: the screen already stands and the card changes as they start, so the text needs less of a head start */
export const WALK_LEAD = 150;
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
  drop: (path) => { if (!path.startsWith(LINES_DIR)) try { unlinkSync(path); } catch {} },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
}, LEAD);

/** Puts one sentence in the queue. Does not cut off the previous speech; speaks after it. */
const koreanSaid = new Set<string>();
export function enqueue(text: string, o: { korean?: boolean; lead?: number } = {}) {
  const clean = text.replace(/[*_`#]/g, "").trim();
  if (!clean) return;
  if (o.korean) koreanSaid.add(clean); else koreanSaid.delete(clean);
  const lang = langOf(clean, o.korean);
  const first = !line.speaking();
  if (first) { saidFrom = Date.now(); prevEnd = 0; }
  const t0 = Date.now();
  const wav = synth(clean, lang);
  void wav.then(() => { madeMs.set(clean, Date.now() - t0); if (madeMs.size > 50) madeMs.delete(madeMs.keys().next().value!); });
  line.push({ id: ++seqId, text: clean, wav, first, lead: o.lead });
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
  takeBack();
}

export const isSpeaking = () => line.speaking();
