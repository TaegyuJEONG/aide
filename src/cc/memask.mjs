// The user's yes before anything is remembered (2026-12-09, reason: always ask the user before remembering. The main had
// written a 'backlog' line with remember without asking; the user said it was something to build, not to remember).
// remember (src/cc/main.ts, main and every role) calls check() before the Opus gate (memory-gate.ts). It saves only when
//   (1) the user asked for it themselves: the newest thing the user said (within DIRECT_MS) is "기억해 줘" ("remember this") and the like, AND
//       what they said to remember is what is being saved (covers()), or
//   (2) the user says yes to the question CODE asks (D77, the user's request): the question is one thing on the floor (src/floor.ts), {id, drawer, text}. pump() says it once
//       nobody else's question is out; answer() takes the yes floor gives that very question and saves its own text.
//       Whoever calls remember (main, role, PM) gets the same: it asks nothing itself.
// The user's words for (1) are the "heard" lines of data/history.jsonl (widegrant.mjs heardLines); lines code puts in itself
// ("[자동]" ([auto])) do not count. A role cannot make a yes: it cannot reach the floor, and its tools may not write history.jsonl or
// these files (widesearch.mjs touchesGrant).
// Files: AIDE_HOME/work/mem-ok/pending.json: what is to be asked or was asked. Any error reading: no yes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { heardLines } from "./widegrant.mjs";
import { isEn, L, needsEn } from "../lang.mjs";

export const DIRECT_MS = 15 * 60_000, PENDING_MS = 30 * 60_000;
export const dirOf = (o = {}) => o.dir ?? join(process.env.AIDE_HOME || join(homedir(), ".aide"), "work", "mem-ok");
const read = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };
const write = (dir, v) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "pending.json"), JSON.stringify(v, null, 1)); };

/** same text, give or take spaces, punctuation and case */
export const norm = (s) => String(s ?? "").toLowerCase().replace(/[\s"'`“”‘’.,!?·…:;()\[\]{}<>~\-_/]+/g, "");
const same = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 8 && (x.includes(y) || y.includes(x)))); };

/** words code put in itself, not the user's */
const byCode = (t) => /^\s*\[(자동|auto)\]/i.test(t);
const NEG = /(기억|외워|외우|메모|저장|남기|적)[^.!?\n]{0,10}(하지\s*마|하지\s*말|말아|말고|안\s*해|않아도|필요\s*없|하지\s*않)|(기억|저장)\s*(안|말)/;
const label = (s) => s.replace(/^\[[^\]]*\][^:]*:/, "");
const pressed = (s) => /^\[(답|버튼|answer|button)\]/i.test(s);

/** the user asks to remember something themselves ("기억해 줘" ("remember this"), "이거 기억해 둬" ("keep this in mind"), "외워 둬" ("memorize it"), "remember this") */
export function isDirect(t) {
  const s = String(t ?? "");
  if (byCode(s) || pressed(s) || NEG.test(s)) return false;
  if (/기억(해|하)\s*(요|니|나|냐)?\s*\?|기억\s*나|기억하니|기억하냐/.test(s)) return false; // a question ("그거 기억해?" ("do you remember that?"))
  return /기억\s*(해|하자|해야|하고\s*있어|할\s*것)|기억에\s*(남겨|넣어|적어|저장)|외워\s*(줘|둬|놔)|메모해|\bremember\s+(this|that|it)\b|\bremember\s*:/i.test(s);
}

/** a no to the ask */
export function isNo(t) {
  const s = String(t ?? "").trim();
  if (pressed(s)) return /(아니|나중|\bno\b|later|skip|하지\s*마)/i.test(label(s));
  return NEG.test(s) || /^(아니|아뇨|노\b|싫어|그만|됐어|안\s*돼|하지\s*마|no\b|nope)/i.test(s);
}

/** a yes to the ask: said ("네" ("yes"), "좋아" ("good"), "그래 기억해" ("yes, remember it")), or a yes button ("[답] Coder: 기억하기" ([answer] Coder: remember)) */
export function isYes(t) {
  const s = String(t ?? "").trim();
  if (!s || byCode(s) || isNo(s)) return false;
  if (pressed(s)) return /(기억|저장|남기|적기|넣기|네|좋아|예|yes|ok|remember|save)/i.test(label(s));
  return isDirect(s) || /^(네|넵|예|응|어|엉|ㅇㅇ|좋아|좋습니다|그래|그러자|그렇게\s*해|맞아|오케이|ok|okay|yes|yep|sure|기억|저장|남겨|적어)/i.test(s);
}

/** the user's own words, newest last */
const said = (o) => heardLines(o).filter((e) => !byCode(String(e.text ?? "")));

/** words that carry nothing of their own in a line to remember */
const EMPTY = /^(사용자|기억|한다|있다|없다|이다|것|the|is|are|to|of|an|and|user)/i;
/** is what the user said to remember the thing being saved? Most of the line's words (Korean: their first two letters, so
 *  particles and endings do not count) and every number of it are in what they said. Not sure is no: code then asks. */
export function covers(said, text) {
  const heard = norm(said);
  const words = String(text ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && !EMPTY.test(w));
  if (!words.length) return false;
  if ((String(text ?? "").match(/\d+/g) ?? []).some((n) => !heard.includes(n))) return false;
  const stem = (w) => (/[가-힣]/.test(w) ? w.slice(0, 2) : w);
  return words.filter((w) => heard.includes(stem(w))).length / words.length >= 0.6;
}

const FILE = "pending.json";
const live = (dir, now) => read(join(dir, FILE), []).filter((p) => now - p.at < PENDING_MS);
const keep = (dir, list) => { try { write(dir, list); } catch {} };

const WAIT = "Not saved yet. The code handles asking the user: when the speech is quiet, the code reads that content out and asks \"Should I remember that?\", and if the answer is \"yes\", the code saves it. "
  + "Do not ask (and do not write the §답 (answer) of the final report), do not call remember again, and carry on with what you were doing without mentioning memory. Do not end what you say with a question.";

/**
 * May this be remembered now? {ok, how: "direct", heardAt} or {ok: false, text} (the text goes back to the caller).
 * A call that may not is queued for code to ask (pump). The same line is asked once (D38): after that only the user asking
 * again ("기억해 줘" ("remember this")) brings the question back, and a no stays a no.
 */
export function check(drawer, text, o = {}) {
  const now = o.now ?? Date.now(), dir = dirOf(o);
  const words = said(o).filter((e) => e.at <= now);
  const last = words[words.length - 1];
  const direct = !!last && now - last.at < DIRECT_MS && isDirect(last.text);
  const list = live(dir, now);
  const p = list.find((x) => same(x.text, text));
  if (direct && covers(last.text, text)) {
    if (p) keep(dir, list.filter((x) => x !== p));
    return { ok: true, how: "direct", heardAt: last.at };
  }
  if (p) {
    const again = direct && p.state !== "new" && last.at > p.askedAt;
    if (!again && p.state === "no") return { ok: false, text: "Not saved: the user said not to remember it. Do not ask again." };
    if (!again && p.state === "asked") return { ok: false, text: "Not saved: this was already asked about once and no \"yes\" was heard. Do not ask again." };
    if (again) { Object.assign(p, { state: "new", at: now }); keep(dir, list); }
    return { ok: false, text: WAIT };
  }
  // the user hears the line itself before saying yes: in English mode it has to be English (a failed translation would ask about nothing)
  if (isEn() && needsEn(text)) return { ok: false, text: "Not saved and not asked yet: Aide is in English mode and the user has to hear this line. Write it in plain English and call remember again." };
  list.push({ id: `memory:${now.toString(36)}-${list.length}`, drawer: String(drawer || "나"), text: String(text ?? ""), at: now, state: "new" });
  keep(dir, list);
  return { ok: false, text: WAIT };
}

/** "나" ("me", the user's own drawer) and a project's, as the user hears them */
const drawerEn = (d) => (/^(나|me)$/i.test(String(d).trim()) ? "your personal notes" : `the ${String(d).replace(/ · /g, " ")} project notes`);
export const question = (p) => L(`기억해 둘 내용이에요: "${p.text}" 이걸 ${p.drawer} 서랍에 기억해 둘까요?`,
  `Here is something worth remembering: "${p.text}" Should I save it to ${drawerEn(p.drawer)}?`);

/** Nobody is talking: ask the oldest line not asked yet, if no other question is out. floor: src/floor.ts, say: the voice. */
export function pump(floor, say, o = {}) {
  const now = o.now ?? Date.now(), dir = dirOf(o);
  if (floor.open()) return false;
  const list = live(dir, now);
  const p = list.find((x) => x.state === "new");
  if (!p) return false;
  Object.assign(p, { state: "asked", at: now, askedAt: now });
  keep(dir, list);
  const text = question(p);
  floor.asked({ id: p.id, kind: "memory", text, who: "Aide (you)", holdMs: floor.MAIN_HOLD_MS, data: { drawer: p.drawer, text: p.text } }, now);
  say(text);
  return true;
}

/**
 * The owner of floor's "memory" questions (floor.own): q is the question the user heard, so its own drawer and text are what
 * a yes saves. A bare "네" ("yes") or its button arrives from floor.reply. Through the main's `question` tool (how "main") the main
 * only names it: the user's own words right after the question must be a yes (floor.lastReply).
 * save(drawer, text) writes it; dropped() hears a no.
 */
export function answer(floor, a, q, how, { save, dropped, ...o }) {
  const dir = dirOf(o), now = o.now ?? Date.now();
  const list = live(dir, now), p = list.find((x) => x.id === q.id);
  if (a === "later") return L("물음은 두었어. 다시 묻지 않아.", "The question is left. It is not asked again.");
  if (a === "yes" || a === "now") {
    if (how === "main") {
      const l = floor.lastReply();
      if (!l || l.q.id !== q.id || !l.fresh || !isYes(l.words)) return { no: "Not saved: what the user said right after that question was not a \"yes\"." };
    }
    keep(dir, list.filter((x) => x !== p));
    save(q.data.drawer, q.data.text);
    return how === "main" ? "The code saves it and says the result. Do not add anything." : L("기억하기", "Remember");
  }
  if (p) { p.state = "no"; keep(dir, list); }
  dropped?.();
  return L("기억 안 함", "Not remembered");
}
