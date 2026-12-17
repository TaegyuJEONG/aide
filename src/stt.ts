// 받아쓰기: 로컬 Whisper(large-v3-turbo, mlx). tts/stt_server.py를 한 번 띄워두고 요청마다 쓴다.
// 서버가 없거나 실패하면 null을 돌려준다 (그러면 macOS 받아쓰기 결과를 대신 쓴다).
import { AIDE_HOME } from "./aide-paths.js";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { settings } from "./settings.js";

// 받아쓰기 언어: VS_STT_LANG > 설정 locale의 앞부분(en-US → en, ko-KR → ko). 지금은 영어만 지원해서 기본은 en.
const sttLanguage = () => process.env.VS_STT_LANG ?? (String(process.env.VS_LOCALE ?? (settings() as any).locale ?? "").split("-")[0] || "en");

const PY = resolve("tts/.venv/bin/python");
let server: ChildProcess | null = null;
let ready = false;
const waiting: ((r: any) => void)[] = [];

export function startWhisper(onLog: (s: string) => void = () => {}) {
  if (!existsSync(PY) || process.env.VS_STT === "macos") {
    onLog("받아쓰기: macOS (Whisper 없음)");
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
      onLog(`받아쓰기: Whisper large-v3-turbo (준비 ${msg.load_ms}ms)`);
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
    // 시간이 지나도 대기열 자리는 남겨둔다 (늦게 온 응답이 다음 요청 몫으로 잘못 가지 않게)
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
