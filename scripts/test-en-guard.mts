// English mode lock (2026-12-18, src/en-guard.mjs): with the language setting in English, no Hangul reaches a card, a box or
// the voice, and code does it, not the prompt. With the setting in Korean, nothing changes.
// Without Claude: the real role-start hook process, the title at its source, the box state, the "finished" question, and the
// one line every sentence passes on its way to the voice.
//   mkdir -p /tmp/en-guard-test && cd /tmp/en-guard-test && npx --prefix ~/work/aide tsx ~/work/aide/scripts/test-en-guard.mts
// (from an empty folder: the inbox writes ./data of the folder it runs in)
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as res } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = res(dirname(fileURLToPath(import.meta.url)), "..");
const resolve = (p: string) => res(ROOT, p);
process.env.AIDE_HOME = mkdtempSync(join(tmpdir(), "en-guard-home-")); // an empty Aide home: nothing of the live Aide is touched
const g: any = await import("../src/en-guard.mjs");
const { Inbox } = await import("../src/inbox.js");
const { REPORT_BY } = await import("../src/cc/main.js");
const EN = { VS_LOCALE: "en-US" }, KO = { VS_LOCALE: "ko-KR" };
const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7AF\uD7B0-\uD7FF]/;
let failed = 0;
const ok = (name: string, cond: boolean, more = "") => { console.log(`${cond ? "✓" : "✗"} ${name}${!cond && more ? `  (${more})` : ""}`); if (!cond) failed++; };
const deepHangul = (v: any, skip: string[] = [], k = ""): boolean =>
  typeof v === "string" ? !skip.includes(k) && HANGUL.test(v)
    : Array.isArray(v) ? v.some((x) => deepHangul(x, skip, k))
    : v && typeof v === "object" ? Object.entries(v).some(([kk, x]) => deepHangul(x, skip, kk)) : false;

// the title that started it all
const DESC = "둘러보기 · 목업 개선점 짚기";
const LINE = `Aide Designer (${DESC}) finished. Want to hear it now?`;

console.log("1. the role-start hook (real process: src/cc/background.mjs)");
const hook = (env: any, description: string) => {
  const r = spawnSync(process.execPath, [resolve("src/cc/background.mjs")], {
    input: JSON.stringify({ tool_name: "Agent", tool_use_id: "t1", tool_input: { subagent_type: "aide:designer", description, prompt: "한국어 지시도 괜찮다", run_in_background: true } }),
    env: { ...process.env, ...env, AIDE_HOME: process.env.AIDE_HOME }, encoding: "utf8" });
  try { return JSON.parse(r.stdout || "null"); } catch { return null; }
};
const denied = (o: any) => o?.hookSpecificOutput?.permissionDecision === "deny";
const enKo = hook(EN, DESC);
ok("English mode: a Korean job title is turned down", denied(enKo), JSON.stringify(enKo));
ok("  and the reason tells the main to write it in English", /Write the description in plain English/.test(enKo?.hookSpecificOutput?.permissionDecisionReason ?? ""));
ok("English mode: an English job title passes", !denied(hook(EN, "Review tour of the onboarding mockup")));
ok("English mode: a Korean prompt with an English title passes (the prompt is for the model)", !denied(hook(EN, "Mockup review")));
ok("Korean mode: a Korean job title passes", !denied(hook(KO, DESC)));
ok("other tools are not judged", g.agentTitleCheck({ tool_name: "Bash", tool_input: { description: DESC } }, EN) === null);

console.log("2. the title at its source (cc/main.ts task_started → card, box, work list, 'finished' line)");
ok("English mode: a Korean title becomes '<Role> task'", g.enTitle(DESC, "Designer", EN) === "Designer task");
ok("English mode: an English title stays", g.enTitle("Review tour", "Designer", EN) === "Review tour");
ok("Korean mode: the Korean title stays", g.enTitle(DESC, "Designer", KO) === DESC);
const main = readFileSync(resolve("src/cc/main.ts"), "utf8");
const from = main.indexOf('e.subtype === "task_started"'), started = main.slice(from, main.indexOf('e.subtype === "task_notification"', from));
ok("main.ts takes the role's title only through enTitle", /enTitle\(e\.description/.test(started) && !/String\(e\.description \?\? ""\)\.slice/.test(started));

console.log("3. the box the helper app draws (coworker.ts ui() → data/ui.json)");
const box = { mode: "idle", heard: "사용자가 한 말", tool: "파일 읽기: x.ts", reply: LINE,
  roles: [{ task: "a7ae", title: `Designer · ${DESC}`, steps: [{ text: "목업 다듬기", state: "done" }] }],
  inbox: { count: 1, items: [{ id: "a7ae", who: "Designer", title: DESC }] } };
const KEEP = ["mode", "state", "id", "key", "task", "hearKey", "url", "icon", "file", "shot", "image", "heard", "draft"];
const shownEn = g.enOnlyDeep(box, KEEP, EN);
ok("English mode: no Hangul anywhere in the box but the user's own words", !deepHangul(shownEn, ["heard"]), JSON.stringify(shownEn));
ok("  the reply keeps its English", shownEn.reply === "Aide Designer finished. Want to hear it now?", shownEn.reply);
ok("  the card keeps the role name", shownEn.roles[0].title === "Designer", shownEn.roles[0].title);
ok("Korean mode: the box is as it was", JSON.stringify(g.enOnlyDeep(box, KEEP, KO)) === JSON.stringify(box));
const cw = readFileSync(resolve("src/coworker.ts"), "utf8");
const uiFn = cw.slice(cw.indexOf("function ui(mode"), cw.indexOf("try { writeFileSync(UI, json)"));
ok("coworker.ts runs the box through enOnlyDeep before it writes the file", /enOnlyDeep\(/.test(uiFn));

console.log("4. the voice (every sentence passes coworker.ts speakLine on its way to voice.ts enqueue)");
ok("English mode: the line that was heard is said without the Korean", g.enOnly(LINE, "", EN) === "Aide Designer finished. Want to hear it now?");
ok("English mode: a sentence all in Korean is not said", g.enOnly("끝났어요. 들으실래요?", "", EN) === "");
ok("Korean mode: Korean is said", g.enOnly("끝났어요.", "", KO) === "끝났어요.");
const sl = cw.slice(cw.indexOf("function speakLine("), cw.indexOf("function caption()"));
ok("speakLine filters before enqueue", sl.indexOf("enOnly(") > -1 && sl.indexOf("enOnly(") < sl.indexOf("enqueue("));
ok("only speakLine hands sentences to the voice", (cw.match(/\benqueue\(/g) ?? []).length === 1);

console.log("5. the 'finished' question (src/inbox.ts)");
const inbox = (ko: boolean) => new Inbox({ floorBusy: () => true, speak: () => {}, patch: () => {}, reportBy: REPORT_BY, file: join(process.env.AIDE_HOME!, `inbox-${ko}.json`), ko: () => ko });
const item = { text: "보고", who: ["Aide Designer"], at: Date.now(), title: DESC };
process.env.VS_LOCALE = "en-US";
const qEn = inbox(false).question(item as any, 1);
ok("English mode: the question has no Hangul", !HANGUL.test(qEn), qEn);
ok("  and still names who finished", /^Aide Designer finished/.test(qEn), qEn);
process.env.VS_LOCALE = "ko-KR";
ok("Korean mode: the question names the Korean title", inbox(true).question(item as any, 1).includes(DESC));

console.log("6. tour scripts (src/tour/check.ts sends a Korean one back; src/tour/tour.mjs strips before it plays)");
const tour = { title: "Mockup review", url: "http://x/", bye: "둘러보기를 마쳤어요.", steps: [
  { title: "Start", target: "#a", say: "This is the start." },
  { title: "목업", target: "#b", say: "여기를 고쳐요.", change: { before: "줄글 목록", after: "Three columns" } }] };
ok("English mode: the check names the Korean parts", JSON.stringify(g.tourKorean(tour, EN)) === JSON.stringify(["tour bye", "step 2"]), JSON.stringify(g.tourKorean(tour, EN)));
ok("Korean mode: the check lets it pass", g.tourKorean(tour, KO).length === 0);
const played = g.tourEnglish(tour, EN);
ok("English mode: the tour that plays has no Hangul", !deepHangul(played), JSON.stringify(played));
ok("Korean mode: the tour plays as written", JSON.stringify(g.tourEnglish(tour, KO)) === JSON.stringify(tour));
const chk = readFileSync(resolve("src/tour/check.ts"), "utf8"), tm = readFileSync(resolve("src/tour/tour.mjs"), "utf8");
ok("check.ts runs tourKorean before it opens Chrome", chk.indexOf("tourKorean(") > -1 && chk.indexOf("tourKorean(") < chk.indexOf("spawn(CHROME"));
ok("tour.mjs reads the script only through tourEnglish", /tourEnglish\(JSON\.parse\(readFileSync\(file/.test(tm));

console.log("7. the stripping itself");
const cases: [string, string][] = [
  ["Designer · 목업 다듬기", "Designer"],
  ["역할 'Designer' finished", "'Designer' finished"],
  ["Open the 지원서 page", "Open the page"],
  ["한국어만", ""],
  ["No Korean here.", "No Korean here."],
];
for (const [i, want] of cases) { const got = g.stripHangul(i, ""); ok(`"${i}" → "${want}"`, got === want, got); }

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
