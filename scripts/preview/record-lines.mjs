// Which of the walk's fixed lines have no recording, and (when asked) records them into the voice folder. Nothing is played.
//
//   node --import tsx scripts/preview/record-lines.mjs --voice <folder of recordings>                     only lists them
//   node --import tsx scripts/preview/record-lines.mjs --voice <folder> --python <python> --tts tts/server.py   records them
//
// A recording is named by the hash of its words (shell.html), without the user's name. The beta has no microphone, so the
// wording for someone who types is listed too. Lines made while the walk runs (counts, project names) are not fixed and are
// read by the browser's own voice.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const after = (flag) => { const i = process.argv.indexOf(flag); return i < 0 ? "" : process.argv[i + 1] ?? ""; };
const voice = after("--voice") && resolve(after("--voice")), python = after("--python"), tts = after("--tts") && resolve(after("--tts"));
if (!voice) { console.log("Say where the recordings are: --voice <folder>"); process.exit(1); }
const hash = (t) => { let h = 5381; for (let k = 0; k < t.length; k++) h = (h * 33 + t.charCodeAt(k)) >>> 0; return h.toString(16); };

// a home of this program's own: the engine writes nothing, it only asks there whether the user types
const home = mkdtempSync(join(tmpdir(), "aide-lines-"));
process.env.AIDE_HOME = home;
const typed = (on) => { mkdirSync(join(home, "me"), { recursive: true }); writeFileSync(join(home, "me", "permissions.json"), JSON.stringify({ typed: on })); };
const C = await import("../../src/first-run-card.ts");
const T = await import("../../src/first-run-talk.ts");

const table = [];
for (const s of C.stepWords()) table.push(s.say, ...Object.values(s.views ?? {}), ...Object.values(s.noname ?? {}));
table.push(C.COLORED, ...Object.values(T.LINES).filter((l) => typeof l === "string"));
const lines = new Set();
for (const on of [false, true]) {
  typed(on);
  for (const l of table) if (l && !l.includes("[asks]")) lines.add(C.typing(l.replace(/ ?\[your name\]/g, "")));
}
rmSync(home, { recursive: true, force: true });

const missing = [...lines].filter((l) => !existsSync(join(voice, `${hash(l)}.wav`)));
for (const l of missing) console.log(l);
console.log(`\n${missing.length} of ${lines.size} lines have no recording.`);
if (!missing.length || !python || !tts) process.exit(0);

// the voice server reads one request per line and writes one WAV for each
const requests = missing.map((text) => JSON.stringify({ text, lang: "en", speed: 1.0, out: join(voice, `${hash(text)}.wav`) })).join("\n") + "\n";
const run = spawnSync(python, [tts], { input: requests, stdio: ["pipe", "ignore", "inherit"], timeout: 30 * 60_000 });
const made = missing.filter((l) => existsSync(join(voice, `${hash(l)}.wav`))).length;
console.log(`Recorded ${made} of ${missing.length}.${run.status ? " The voice server stopped early." : ""}`);
process.exit(made === missing.length ? 0 : 1);
