// Aide never brings up macOS's Chrome question (src/chrome-consent.ts, src/cc/page.ts), with stand-ins for macOS.
import { held } from "../src/chrome-consent.js";
import { readPage } from "../src/cc/page.js";
let bad = 0; const ok = (name: string, c: boolean) => { console.log(`${c ? "✓" : "✗"} ${name}`); if (!c) bad++; };
const w = (running: boolean, answer: string) => ({ running: async () => running, consent: async () => answer });
ok("Chrome not running: nothing held", !(await held(w(false, "ask"))));
ok("never answered, or no: nothing is sent to Chrome", (await held(w(true, "ask"))) && (await held(w(true, "denied"))) && (await held(w(true, "unknown"))));
ok("allowed: it may", !(await held(w(true, "granted"))));
let script = "";
const p = await readPage(500, {}, { jxa: async (s: string) => { script = s; return JSON.stringify({ front: "Google Chrome", frontPid: 7 }); },
  read: async () => ({ ok: true, app: "Google Chrome", window: "Ink fish - Google Chrome", web: "http://x.test/fish", text: "[웹 페이지] x\nA fish", ms: 1 }) as any });
ok("the page, its address and its title come without asking Chrome", p.url === "http://x.test/fish" && p.title === "Ink fish" && /A fish/.test(p.text ?? "") && script.indexOf("if (!q.win) return") < script.indexOf("Application('Google Chrome')"));
console.log(bad ? `\n${bad} failed` : "\nall passed"); process.exit(bad ? 1 : 0);
