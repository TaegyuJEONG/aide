// No Korean in the English setting (2026-12-17). Run: npx tsx scripts/check-english.mts
//   --only scan,box    only these parts    --repo cc    the scan of Command Center
//   --accept                 write the baseline again (only for text no user sees or hears: scripts/english-scan.mjs)
// Command Center: CC_DIR, else the folder next to this one. Everything runs in a temp HOME with an EMPTY translation cache.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accept, scan } from "./english-scan.mjs";

const AIDE = resolve(import.meta.dirname, "..");
const arg = (n: string) => { const i = process.argv.indexOf(n); return i < 0 ? "" : process.argv[i + 1] ?? ""; };
const CC = [process.env.CC_DIR, resolve(AIDE, "..", "command-center"), join(homedir(), "work", "command-center")]
  .find((d) => d && existsSync(join(d, "cc", "server.py")))!;
const only = arg("--only").split(",").filter(Boolean), repo = arg("--repo") === "cc" ? "cc" : "aide";
const run = (part: string) => !only.length || only.includes(part);

if (process.argv.includes("--accept")) { accept(repo === "cc" ? CC : AIDE, repo); console.log("baseline written"); process.exit(0); }

let bad = 0;
const fail = (what: string) => { bad++; console.log(`  FAIL ${what}`); };
const HAN = /[가-힣ㄱ-ㅎㅏ-ㅣ]/;
/** code's own text: real English, not Korean and not the translator's placeholder */
const english = (name: string, v: unknown) => {
  const t = typeof v === "string" ? v : JSON.stringify(v);
  if (HAN.test(t) || /English text not available|translating…/.test(t)) fail(`${name}: ${t.slice(0, 160)}`);
};
const is = (name: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };

if (run("scan")) {
  for (const x of scan(repo === "cc" ? CC : AIDE, repo)) fail(`Korean with no English: ${x.file}:${x.line} ${x.text}`);
}

if (run("box") && repo === "aide") {
  const T = mkdtempSync(join(tmpdir(), "english-box-"));
  Object.assign(process.env, { HOME: join(T, "home"), AIDE_HOME: join(T, "home", ".aide"), VS_LOCALE: "en-US", VS_TRANSLATIONS: join(T, "translations.json"), VS_CLAUDE: "/usr/bin/false" });
  mkdirSync(process.env.AIDE_HOME!, { recursive: true });
  const lang = await import("../src/lang.mjs");
  const show = await import("../src/show.js"), asks = await import("../src/asks.js"), buttons = await import("../src/ask-buttons.js");

  // the role box: a tour is ready (what the user saw in Korean, 2026-12-17)
  const report = "I changed the settings screen.\n§맥락 The settings screen changed.";
  const view = asks.viewAsk(report, null, false, true);
  english("tour-ready question", [view.question, view.yes, view.no, view.context]);
  is("its box buttons", buttons.boxButtons(view.question, null, false).picks, [view.yes, view.no]);
  for (const pending of [true, false]) {
    const q = show.choiceQuestion(pending, false);
    english("view question", q);
    is(`buttons under "${q}"`, buttons.answersFor(q, false), [pending ? show.applyLabel() : show.showLabel(), show.tellLabel()]);
  }
  is("button Tell me", show.viewMode("ready", { by: "button", label: show.tellLabel() }), "tell");
  is("button Tour", show.viewMode("ready", { by: "button", label: show.showLabel() }), "show");
  is("said just tell me", show.viewChoice("just tell me"), "tell");
  is("said show me", show.viewChoice("show me"), "show");
  is("a report's own tour question is dropped", show.withoutViewQuestion("Done. Want me to show it to you?"), "Done.");
  const own = asks.parseAsk("I fixed it. Should I push it?")!;
  english("a role's own question box", own);
  is("its buttons", [own.yes, own.no], ["Yes", "No"]);

  // the main box: reports and questions code writes
  const { Inbox } = await import("../src/inbox.js");
  const item = { key: "k", at: Date.now(), who: ["Aide Coder"], title: "settings", text: "Done.", task: "a1", show: { script: "/x.json", ready: true, choice: true } };
  for (const n of [1, 3]) english("inbox question", (Inbox.prototype as any).question.call({ ko: () => false, heardTasks: new Set(), followUp: false }, item, n));
  const restart = await import("../src/restart.js");
  for (const stage of ["before", "drain"] as const) english("restart question", restart.unsafeSentence([{ who: "Coder", what: "build" } as any], stage));
  const brief = await import("../src/restart-brief.js");
  english("restart brief", brief.briefText({ done: 2, resuming: 1, waiting: 1 } as any, false));
  const memask = await import("../src/cc/memask.mjs");
  is("memory question", ["나", "Aide", "Aide · Coder"].map((drawer) => memask.question({ text: "I prefer short reports", drawer })), [
    'Here is something worth remembering: "I prefer short reports" Should I save it to your personal notes?',
    'Here is something worth remembering: "I prefer short reports" Should I save it to the Aide project notes?',
    'Here is something worth remembering: "I prefer short reports" Should I save it to the Aide Coder project notes?']);
  // what the 2026-12-23 question went through: pumped by code onto the floor, said, answered. The translator is off (VS_CLAUDE false)
  const floor = await import("../src/floor.js");
  const mem = { dir: join(T, "mem-ok"), heard: () => [] } as any, said: string[] = [];
  is("a Korean line is sent back to be written in English, not asked", [memask.check("Aide", "온보딩은 순서가 중요하다", mem).ok, memask.pump(floor as any, (t: string) => said.push(t), mem)], [false, false]);
  memask.check("Aide", "Onboarding: show what we do, in order", mem);
  is("the English line is asked", memask.pump(floor as any, (t: string) => said.push(t), mem), true);
  english("what is said", said);
  english("the question's buttons", buttons.boxButtons(said[0] ?? "", floor.current(), false));
  for (const a of ["yes", "no", "later"] as const) english(`the chip after "${a}"`, memask.answer(floor as any, a, floor.current()!, "reply", { save() {}, dropped() {}, ...mem }));
  // every short reply code gives to a question it asked itself: it is the shortcut chip's label
  const owned = readFileSync(join(AIDE, "src/coworker.ts"), "utf8") + readFileSync(join(AIDE, "src/inbox.ts"), "utf8") + readFileSync(join(AIDE, "src/resume.ts"), "utf8");
  for (const m of owned.matchAll(/return ("[^"\n]*[가-힣][^"\n]*");/g)) fail(`a chip label only in Korean: ${m[1]}`);
  const amount = (await import("../src/cc/salary.js")).amount;
  is("salary as said", [amount("63000", "EUR gross per year"), amount("4000", "EUR net/month")], ["63,000 EUR a year before tax", "4,000 EUR a month after tax"]);
  const loaded = await import("../src/cc/loaded.js");
  english("memory row", loaded.rowOf(loaded.mainParts("[나] \n- one\n\n[팩 목록]\n- Demo: x\n\n[일지] 최근 3일\n- #1 did it")).title);
  const steps = await import("../src/cc/steps.mjs"), durations = await import("../src/cc/durations.mjs");
  english("step line", steps.labelOf('node steps.mjs set --step "One" --step "Two"'));
  english("minutes", [durations.mins(30_000), durations.mins(4 * 60_000), durations.mins(65 * 60_000)]);
  const workboard = await import("../src/cc/workboard.mjs");
  english("spoken board summary", [workboard.turnSay({ n: 0, items: [], stuck: 1 }), workboard.turnSay({ n: 7, stuck: 1, items: [{ need: "answer", role: "Coder", question: "Push?" }] })]);
  writeFileSync(join(process.env.AIDE_HOME!, "tasks.jsonl"), ["running", "failed"].map((status, i) => JSON.stringify({ id: `a${i}`, at: new Date().toISOString(), status, role: "Coder", pack: "Demo", goal: "fix", aide: 999999 })).join("\n") + "\n");
  const cards = (workboard as any).board({ home: process.env.AIDE_HOME, claudeProjects: join(T, "none") }).cards;
  is("work board has its two cards", cards.length, 2);
  english("work board cards", cards.map((c: any) => [c.chip, c.area, c.role]));

  // old stored text and model text: nothing Korean while there is no English, and not after the translation failed
  const state = () => ({ mode: "speaking", heard: "내가 한 말", reply: "예전에 저장한 보고예요.", roles: [{ title: "설정 화면 고치기", ask: { question: "이대로 할까요?" },
    steps: [{ kind: "tool", title: "파일 찾기", details: ["둘러보기|말로"] }, { kind: "tool", title: "Search text: 말로 설명", details: ["Coder", 'grep -rn "말로 설명" src'] },
    { kind: "tool", title: "Read file: 지원 목록.md", details: ["/x/지원 목록.md"] }, { kind: "tool", title: "파일 읽기 · 보고.md", details: [] }, { kind: "memory", title: "기억 찾기 · Demo", details: ["지원서"] }] }] });
  for (const when of ["before asking", "after a failed translation"]) {
    const missing: string[] = [];
    const out: any = lang.english(state(), missing);
    const [grep, search, file, read, memory] = out.roles[0].steps;
    is(`${when}: what the user said stays`, out.heard, "내가 한 말");
    is(`${when}: tool arguments lose only their Korean`, [grep.details, search.title, search.details, file.title, file.details, read.title],
      [["(Korean)|(Korean)"], "Search text: (Korean)", ["Coder", 'grep -rn "(Korean)" src'], "Read file: (Korean).md", ["/x/(Korean).md"], "Read file · (Korean).md"]);
    is(`${when}: a fixed tool title needs no translator`, grep.title, "Find files");
    const rest = JSON.stringify([out.reply, out.roles[0].title, out.roles[0].ask, out.roles[0].steps]);
    if (HAN.test(rest)) fail(`${when}: Korean in the box: ${rest}`);
    await lang.translate(missing);
  }
  is("spoken text whose translation failed", lang.cached("예전에 저장한 보고예요."), lang.UNAVAILABLE);
  is("translate() never hands back Korean", await lang.translate(["새로 온 한국어 글"]), [lang.UNAVAILABLE]);
  // a translation that left a quoted Korean word in: in a tool line, and in the line about what Aide is doing now
  writeFileSync(process.env.VS_TRANSLATIONS!, JSON.stringify({ '코더: "말로" 찾기': 'Coder: find "말로"' }));
  const fresh: any = await import("../src/lang.mjs?quoted" as string);
  const left: any = fresh.english({ tool: '코더: "말로" 찾기', roles: [{ steps: [{ kind: "tool", title: '코더: "말로" 찾기', details: [] }] }] }, []);
  is("a quoted Korean word in a tool line", [left.tool, left.roles[0].steps[0].title], ['Coder: find "(Korean)"', 'Coder: find "(Korean)"']);
  // the "Brought memory" row: a sentence per line, new or kept from before (QA 2026-12-24: "Claude Code(Korean)"), with no translator
  const both = async (run: () => any) => { process.env.VS_LOCALE = "ko-KR"; const ko = await run(); process.env.VS_LOCALE = "en-US"; return [ko, await run()]; };
  const never = () => new Promise<any>((ok) => loaded.showWhenAttached([], () => join(T, "none"), ok, 0));
  const card = "[나] \n- one\n- two\n\n[팩 목록]\n- Demo: x\n- Shop: y\n\n[일지] 최근 3일\n- #1 did it\n- #2 did more";
  const role = "[팩 공통 기억] x\n- [demo-1] a\n- b\n[역할 기억] y\n- [coder-1] c";
  for (const make of [never, () => loaded.mainParts(card), () => loaded.cardParts(role)]) {
    const rows = await both(async () => loaded.rowOf(await make()));
    english("memory row, new", [rows[1].title, rows[1].lines]);
    if (!HAN.test(rows[0].title)) fail("the old memory row was not made in Korean: this check tests nothing");
    const todo: string[] = [], shown: any = lang.english({ steps: [{ kind: "tool", title: rows[0].title, details: rows[0].lines }] }, todo);
    is("memory row kept from before", [shown.steps[0].title, shown.steps[0].details, todo], [rows[1].title, rows[1].lines, []]);
  }
  const kept: any = lang.english({ kind: "tool", title: "기억 들고 옴(일부 잘림): 나 21 · 프로젝트 9 · 일지 40줄 · 자동 목차 60/120줄 · 확인한 답 4 · 글쓰기 안내", details: [
    "나 21줄: me-1~me-20, 번호 없는 줄 1 · 2줄은 200자까지만", "일지 최근 7일 40줄 (#1~#40) · 앞 5줄은 길이 때문에 빠짐", "Claude Code 목차(aide, 자동) 120줄 중 앞 60줄만 · 25,000자에서 잘림",
    "Claude Code 목차(aide, 역할 카드) 12줄", "Claude Code 지침 원본 2개: CLAUDE.md, AGENTS.md · 일부는 앞부분만", "지원자 프로필 30항목 (P1~P30)", "이력서 12조각 (R1~R12)", "CLAUDE.md 12줄"] }, []);
  is("every kept memory shape", [kept.title, ...kept.details], ["Brought memory (partly cut): me 21 · projects 9 · journal 40 · auto index 60/120 · confirmed answers 4 · writing guide",
    "About you: 21 lines: me-1~me-20, 1 without a number · 2 cut at 200 characters", "Journal, last 7 days: 40 lines (#1~#40) · the first 5 left out for length", "Claude Code index (aide, automatic): only the first 60 of 120 lines · cut at 25,000 characters",
    "Claude Code index (aide, role card): 12 lines", "Claude Code guide files (2): CLAUDE.md, AGENTS.md · some only in part", "Applicant profile: 30 items (P1~P30)", "Resume: 12 pieces (R1~R12)", "CLAUDE.md: 12 lines"]);
  const cutTitle = "기억 들고 옴: 나 21 · 프로젝트 9 · 일지 40줄 · 자동 목차 60/120줄 · 확인한 답 4 · 프로필 30 · 글쓰기".padEnd(60, "기").slice(0, 60);
  english("a kept memory title cut inside a word", (lang.english({ kind: "tool", title: cutTitle, details: [] }, []) as any).title);
  // the mark on a thinking task's title (2026-12-17: "Aide PM (고민 (thinking) · Skydive vs Aide direction)")
  const marked: string[] = [];
  const titles: any = lang.english({ roles: [{ title: "고민 · Skydive vs Aide direction", role: "고민" }, { title: "되물음 · Plan" }], ask: "Aide PM (고민 · Skydive vs Aide direction)" }, marked);
  is("thinking titles", [titles.roles[0].title, titles.roles[0].role, titles.roles[1].title, titles.ask], ["Thinking · Skydive vs Aide direction", "Thinking", "Follow-up · Plan", "Aide PM (Thinking · Skydive vs Aide direction)"]);
  is("nothing left to translate", marked, []);
  is("said aloud", await lang.translate(["Aide PM (되물음 · Plan)"]), ["Aide PM (Follow-up · Plan)"]);
  const { MAIN } = await import("../src/cc/prompts.js");
  is("the main is told to write them in English", [/"Thinking · topic"/.test(MAIN), /"Follow-up · topic"/.test(MAIN), /고민 · |되물음 · /.test(MAIN)], [true, true, false]);
  rmSync(T, { recursive: true, force: true });
}

console.log(bad ? `English mode: ${bad} failed` : "English mode: ok");
process.exit(bad ? 1 : 0);
