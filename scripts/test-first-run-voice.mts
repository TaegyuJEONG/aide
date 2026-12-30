// An English first run is spoken in English to the end (F4, "en"), whatever letters the name or a line holds: every line of
// the walk, with names in several scripts, cut into the pieces the voice gets. With the speech model present (tts/.venv, or
// TTS_PY) the pieces also go through tts/server.py into WAV files that are thrown away: nothing is ever played.
//   npx tsx scripts/test-first-run-voice.mts
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const REAL = process.env.HOME ?? ""; // the speech model's cache is read from there, by the speech server only
const T = mkdtempSync(join(tmpdir(), "voice-"));
Object.assign(process.env, { HOME: T, AIDE_HOME: join(T, "aide"), VS_LOCALE: "en-US", VS_MUTE: "1" });
const { langOf, sounded } = await import("../src/voice.js");
const { planSpeech } = await import("../src/speech-plan.js");
const { foreign, latinName } = await import("../src/latin.js");
const { LINES, sayWhat, nameToKeep } = await import("../src/first-run-talk.js");
const { OWN_TAB } = await import("../src/first-job-agents.js");

let bad = 0;
const ok = (c: boolean, what: string, got: unknown = "") => { if (!c) { bad++; console.log(`FAIL  ${what}  ${JSON.stringify(got)}`); } else console.log(`PASS  ${what}`); };

const steps = JSON.parse(readFileSync(resolve("command-center/cc/firstrun-steps.json"), "utf8")).steps;
const table: string[] = steps.flatMap((s: any) => [s.say, ...Object.values(s.views ?? {}), ...Object.values(s.off ?? {}), ...Object.values(s.noname ?? {}), s.hear]).filter(Boolean);
const korean = "개인 홈페이지"; // a project's own name and a quote from the user's answers
const walk = (name: string) => [
  ...table.map((l) => l.replaceAll("[your name]", name).replaceAll("[asks]", "A text box, a dropdown, yes or no, and a file upload.")),
  ...Object.values(LINES).flatMap((l: any) => (typeof l === "string" ? [l] : [l(korean, "Coder", `It fixes "${name}".`)])),
  ...["name/", "see/fish", "see/esc", "see/back", "project/programs", "build/ask", "yours/ready", "yours/center", "see/", "see/ax", ""].map(sayWhat),
  OWN_TAB, `Hi ${name}. I'll remember that.`, `${name}, your project ${korean} is open. You wrote "${korean}".`,
];
const NAMES = ["민수", "Taegu", "太郎", "José", "Олег"];
const pieces = new Set<string>();
for (const name of NAMES) {
  const all = walk(name).flatMap((l) => planSpeech(l, false, 1.4));
  const wrong = all.filter((p) => langOf(p) !== "en" || foreign(sounded(p, "en")) || /[^\x00-ɏ -⁯]/.test(sounded(p, "en")));
  ok(wrong.length === 0, `${name}: all ${all.length} pieces are en, in Latin letters`, wrong.slice(0, 3));
  all.forEach((p) => pieces.add(p));
}
ok(sounded("Hi 민수.", "en") === "Hi Minsu.", "a Hangul name is romanised", sounded("Hi 민수.", "en"));
ok(sounded("Hi 太郎. I'll remember that.", "en") === "Hi. I'll remember that.", "a name with no reading is left out", sounded("Hi 太郎. I'll remember that.", "en"));
ok(sounded("I'm Aide. Aide's card, then Aide, on AIDE.", "en") === "I'm Aid. Aid's card, then Aid, on Aid.", "the English voice gets the name as the word aid");
ok(latinName("太郎") === null, "no Latin form for Chinese characters");
ok(nameToKeep("태그", { alt: "I'm Tego" }) === "Tego", "the Latin name the Mac heard wins", nameToKeep("태그", { alt: "I'm Tego" }));
ok(nameToKeep("태그") === "Taegeu", "else it is romanised", nameToKeep("태그"));
ok(nameToKeep("민수", { typed: true }) === "민수", "a typed name stays as written");
ok(langOf("무엇을 도와드릴까요, 말씀해 주세요.") === "en", "even a Korean sentence gets the English voice unless Korean was asked for");
process.env.VS_LOCALE = "ko-KR";
ok(langOf("Hi 민수.") === "ko" && langOf("Hi Tego.") === "en", "in Korean the behaviour is as before");
process.env.VS_LOCALE = "en-US";

const PY = process.env.TTS_PY ?? resolve("tts/.venv/bin/python");
if (!existsSync(PY)) console.log("SKIP  the speech model is not here (set TTS_PY)");
else {
  // every piece that differs as sound; one refinement step, because only the language and voice are looked at
  const jobs = [...new Map([...pieces].map((p) => [sounded(p, "en"), p])).values()];
  const server = spawn(PY, [resolve("tts/server.py")], { env: { ...process.env, HOME: process.env.TTS_HOME ?? REAL, VS_VOICE_STEPS: "1" }, stdio: ["pipe", "pipe", "ignore"] });
  const replies: any[] = [];
  let next: ((m: any) => void) | null = null;
  createInterface({ input: server.stdout! }).on("line", (l) => { try { const m = JSON.parse(l); next ? next(m) : replies.push(m); } catch {} });
  const reply = () => new Promise<any>((r) => { if (replies.length) return r(replies.shift()); next = (m) => { next = null; r(m); }; });
  server.on("exit", () => next?.({ ok: false, error: "the speech server stopped" }));
  const ready = await reply();
  ok(!!ready.ready, "the speech server is up", ready);
  const off: unknown[] = [];
  let n = 0;
  const say = async (text: string, lang?: string) => {
    const out = join(T, `${n++}.wav`);
    server.stdin!.write(JSON.stringify({ text, lang, out, speed: 1.4 }) + "\n");
    const m = await reply();
    if (!m.ok || m.lang !== "en" || m.voice !== "F4") off.push({ text, m });
    rmSync(out, { force: true });
  };
  if (ready.ready) {
    for (const p of jobs) await say(sounded(p, langOf(p)), langOf(p));
    await say("Hi Taegu.");
  }
  ok(!!ready.ready && off.length === 0, `tts/server.py made ${n} WAV files, all with lang en and voice F4`, off.slice(0, 3));
  server.kill();
}
rmSync(T, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
