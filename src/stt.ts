// Dictation: local Whisper (large-v3-turbo, mlx). tts/stt_server.py is started once and used for each request.
// If the server is missing or fails, returns null (the macOS dictation result is then used instead).
import { AIDE_HOME } from "./aide-paths.js";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { settings } from "./settings.js";

// Dictation language: VS_STT_LANG > the first part of the locale setting (en-US → en, ko-KR → ko). Only English is supported for now, so the default is en.
const sttLanguage = () => process.env.VS_STT_LANG ?? (String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "").split("-")[0] || "en");

const PY = resolve("tts/.venv/bin/python");
let server: ChildProcess | null = null;
let ready = false;
const waiting: ((r: any) => void)[] = [];

export function startWhisper(onLog: (s: string) => void = () => {}) {
  if (!existsSync(PY) || process.env.VS_STT === "macos") {
    onLog("Dictation: macOS (no Whisper)");
    return;
  }
  server = spawn(PY, [resolve("tts/stt_server.py")], { env: { ...process.env, AIDE_HOME: AIDE_HOME() }, stdio: ["pipe", "pipe", "ignore"] });
  createInterface({ input: server.stdout! }).on("line", (line) => {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ready) {
      ready = true;
      onLog(`Dictation: Whisper large-v3-turbo (ready in ${msg.load_ms}ms)`);
    } else waiting.shift()?.(msg);
  });
  server.on("exit", () => {
    ready = false;
    server = null;
    for (const w of waiting.splice(0)) w({ ok: false, error: "server exited" });
  });
  process.on("exit", () => server?.kill());
}

export type Heard = { text: string; lang: string; ms: number };

export function whisper(audio: string, timeoutMs = 20_000): Promise<Heard | null> {
  if (!server || !ready) return Promise.resolve(null);
  return new Promise((res) => {
    // keep the place in the queue even after the time runs out (so a late response does not wrongly go to the next request)
    let done = false;
    const timer = setTimeout(() => ((done = true), res(null)), timeoutMs);
    waiting.push((m) => {
      clearTimeout(timer);
      if (!done) res(m.ok ? { text: m.text, lang: m.lang, ms: m.ms } : null);
    });
    server!.stdin!.write(JSON.stringify({ audio, language: sttLanguage() }) + "\n");
  });
}

export const whisperReady = () => ready;
