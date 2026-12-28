// The ladder, held in code (2026-12-09, the user asked for this). Two hooks in Aide's core plugin (stopguard.ts), so Claude Code runs them for every subagent of the
// main: pack roles, aide-self:think, and Claude Code's own general-purpose.
//   --stop   SubagentStop: a role that ends saying a page or site blocked it (403, 차단 "blocked", 못 열었다 "could not open it", 필터를 못 눌렀다 "could not click the filter") is sent
//            back to the next rung it has not tried: Aide's Chrome by browse → a picture of that tab. A rung counts when
//            the role's own transcript shows the call. A sign-in or a captcha that browse marked as
//            the user's step ([사용자 몫], "the user's part") ends the climb. With every rung tried, the report must carry its "§사다리" ("§ladder") line.
//            At most MAX_BACK times per role; Opus (rung ⑤) is the main's move (prompts.ts MAIN '못 할 것 같을 때', "when it seems it can't be done").
//   --start  SubagentStart: an agent Aide did not write (no "pack:role" name, e.g. general-purpose) gets the ladder rules,
//            which Aide's own roles already carry in the common rules (prompts.ts LADDER, written next to this file as ladder.txt).
// decideStop() and decideStart() are the whole rule, tested in scripts/test-ladder.mts. Any error: no decision.
import { startedDirectly } from "./is-main.mjs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MARK = "[에이드 사다리]";
export const MAX_BACK = 3;

/** words of a report that says the page or site did not let the role in or through */
export const BLOCKED = /\b40[13]\b|\b429\b|forbidden|\bblocked\b|access denied|(could ?n[o']t|unable to|cannot|can't) (open|load|access|reach|click|read|fetch|get)|차단|막혔|막혀|막아|열리지 않|열 수 없|열지 못|못\s?열|읽지 못|못\s?읽|읽을 수 없|못\s?눌|누르지 못|누를 수 없|접근(이|할 수)?\s?(없|안\s?되|막|불가)|가져오지 못|못\s?가져|안\s?열려|안\s?열렸/i;
const REMOTE = /https?:\/\/(?!(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])[:/])[^\s"'<>)\]]+/i;
const WEBWORDS = /웹|사이트|페이지|\bsite\b|\bpage\b|website/i;

/** the role's tool calls and tool results, from its transcript lines (JSONL) */
export function calls(lines) {
  const uses = [], results = [], feedback = [];
  for (const l of lines) {
    let d; try { d = typeof l === "string" ? JSON.parse(l) : l; } catch { continue; }
    const c = d?.message?.content;
    if (d?.type === "user" && typeof c === "string" && c.includes(MARK)) feedback.push(c);
    if (!Array.isArray(c)) continue;
    for (const x of c) {
      if (x?.type === "tool_use") uses.push({ name: String(x.name ?? ""), input: x.input ?? {} });
      if (x?.type === "tool_result") results.push(typeof x.content === "string" ? x.content : JSON.stringify(x.content ?? ""));
      if (x?.type === "text" && typeof x.text === "string" && x.text.includes(MARK) && d?.type === "user") feedback.push(x.text);
    }
  }
  return { uses, results, feedback };
}

const isBrowse = (n) => /(^|__)browse$/.test(n);
const bashCmd = (u) => (u.name === "Bash" ? String(u.input?.command ?? "") : "");

/** which rungs the role tried */
export function rungs(uses) {
  const r = { read: false, aide: false, shot: false };
  for (const u of uses) {
    const cmd = bashCmd(u);
    if (u.name === "WebFetch" || (/\b(curl|wget|http(ie)?)\b/.test(cmd) && REMOTE.test(cmd))) r.read = true;
    if (isBrowse(u.name)) {
      r.aide = true;
      if (/^\s*(screenshot|clickxy)\b/i.test(String(u.input?.do ?? ""))) r.shot = true;
    }
    if (/\$\{?AB\}?\s+screenshot\b/.test(cmd)) r.shot = true;
  }
  return r;
}

/** the page it was about: the last remote address the role read or named */
export function target(uses, message) {
  let url = "";
  for (const u of uses) {
    const s = u.name === "WebFetch" ? String(u.input?.url ?? "") : isBrowse(u.name) ? String(u.input?.url ?? "") : bashCmd(u);
    const m = REMOTE.exec(s); if (m) url = m[0];
  }
  return url || REMOTE.exec(String(message ?? ""))?.[0] || "";
}

const NEXT = {
  aide: (u) => `Open ${u || "that address"} with the browse tool in a background tab of Aide's Chrome (give only the url and leave where empty). Redo what you were doing using the text you receive and the fields and buttons (accessibility tree, @ref): press filters, tabs, and "show more" with do "click @eN", then read again.`,
  shot: () => `With the same hand, call browse do "screenshot" and open the image with Read to look at it: if you see something that wasn't in the accessibility tree (an image, a canvas, a blocking window), click it with do "clickxy X Y" using the coordinates in the image, and redo what you were doing.`,
};
const LABEL = { read: "Web read", aide: "Aide Chrome", shot: "screenshot" };

/** the SubagentStop decision: { decision: "block", reason } or null */
export function decideStop(input, lines) {
  const msg = String(input?.last_assistant_message ?? "");
  if (!msg || !BLOCKED.test(msg)) return null;
  const { uses, results, feedback } = calls(lines);
  if (feedback.length >= MAX_BACK) return null;
  const web = uses.some((u) => u.name === "WebFetch" || isBrowse(u.name) || REMOTE.test(bashCmd(u))) || REMOTE.test(msg) || (WEBWORDS.test(msg) && uses.some((u) => u.name === "WebSearch"));
  if (!web) return null;
  if (results.some((t) => t.includes("[사용자 몫"))) return null; // a sign-in or a captcha: the user's step, said in the report
  const r = rungs(uses), url = target(uses, msg);
  const next = !r.aide ? "aide" : !r.shot ? "shot" : "";
  const tried = Object.entries(r).filter(([, v]) => v).map(([k]) => LABEL[k]).join(", ") || "none";
  const rules = "Do not send, submit, pay, sign up, or enter passwords. If a sign-in or captcha appears, it is [사용자 몫] (the user's part), so ask the user the way browse tells you to. If you get a 429 or a block page, stop on that site.";
  if (next) return { decision: "block", reason: `${MARK} Don't end with "I couldn't do it" yet: there are ladder rungs left. Rungs tried: ${tried}. Next rung: ${NEXT[next](url)} ${rules} Under §자세히 (details) in your final report, leave one line: "§사다리 rung: result → …".` };
  if (!/§\s*사다리/.test(msg)) return { decision: "block", reason: `${MARK} You have tried all the rungs (${tried}). Keep your final report as it is, add just one line under §자세히 (details), "§사다리 rung: result → rung: result", and finish again (the main agent reads this line to decide whether to escalate to Opus).` };
  return null;
}

/** the SubagentStart addition: the ladder for agents Aide did not write */
export function decideStart(input, ladderText) {
  const type = String(input?.agent_type ?? "");
  if (!ladderText || !type || type.includes(":")) return null;
  return { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: `[Aide] Aide assigned you this task. Follow the ladder below.\n${ladderText}` } };
}

function transcript(input) {
  const p = String(input?.agent_transcript_path ?? "");
  try { return p ? readFileSync(p, "utf8").split("\n").filter(Boolean) : []; } catch { return []; }
}

if (startedDirectly(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    const d = process.argv.includes("--start")
      ? decideStart(input, (() => { try { return readFileSync(String(process.argv[process.argv.indexOf("--start") + 1] ?? ""), "utf8"); } catch { return ""; } })())
      : decideStop(input, transcript(input));
    if (d) process.stdout.write(JSON.stringify(d));
  } catch {}
}
