// The voice's waiting line (src/voice.ts), with a stand-in for the speech model and no sound: a line made ahead is ready
// when it is said, what is said now goes before what is only made ahead, and Stop takes back what is not made yet.
//   npx tsx scripts/test-voice-ahead.mts
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const T = mkdtempSync(join(tmpdir(), "ahead-")), asked = join(T, "asked.txt");
mkdirSync(join(T, "tts/.venv/bin"), { recursive: true });
writeFileSync(join(T, "tts/server.py"), "stand-in");
writeFileSync(join(T, "tts/.venv/bin/python"), `#!${process.execPath}
const fs = require("fs"), say = (o) => console.log(JSON.stringify(o));
say({ ready: true, voices: { ko: "F1", en: "F4" } });
require("readline").createInterface({ input: process.stdin }).on("line", (l) => { const r = JSON.parse(l);
  setTimeout(() => { fs.writeFileSync(r.out, "x"); fs.appendFileSync(${JSON.stringify(asked)}, r.text + "\\n"); say({ ok: true, out: r.out, ms: 60, speech_ms: 1000 }); }, 60); });
`);
chmodSync(join(T, "tts/.venv/bin/python"), 0o755);
process.env.HOME = T; process.env.VS_LOCALE = "en-US"; delete process.env.VS_MUTE;
process.chdir(T);
const V = await import("../src/voice.js");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const made = () => (existsSync(asked) ? readFileSync(asked, "utf8").trim().split("\n") : []);
let bad = 0;
const ok = (c: unknown, n: string, x: unknown = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${c ? "" : "  " + JSON.stringify(x)}`); if (!c) bad++; };

V.startVoice();
V.prepare(["One.", "Two.", "Three."]);
await sleep(100);
const now = V.synth("Said now.", "en");
await now; await sleep(400);
ok(made().indexOf("Said now.") < made().indexOf("Three."), "what is said now goes before what is made ahead", made());
const t0 = Date.now(), two = await V.synth("Two.", "en");
ok(two && Date.now() - t0 < 20 && made().filter((x) => x === "Two.").length === 1, "a line made ahead is there at once", made());
ok(two!.out.includes("voice-lines") && existsSync(two!.out), "and is kept on disk", two);
const cut = [V.synth("Cut one.", "en"), V.synth("Cut two.", "en"), V.synth("Cut three.", "en")];
V.stop();
ok((await Promise.all(cut)).every((w) => w === null), "Stop drops what waited to be said");
await sleep(400);
ok(!made().includes("Cut two.") && !made().includes("Cut three."), "and what was not made is not made", made());
V.prepare(["Old."]); V.prepare(["Hi Ann."]); await sleep(300);
ok(made().includes("Hi Ann."), "a changed line is made again", made());
ok(!!(await V.synth("Aide is here.", "en")) && made().includes("Aid is here."), "the voice is given the word aid", made());

rmSync(T, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
