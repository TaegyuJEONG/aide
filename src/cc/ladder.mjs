// The ladder, held in code (2026-12-09, the user asked for this). Two hooks in Aide's core plugin (stopguard.ts), so Claude Code runs them for every subagent of the
// main: pack roles, aide-self:think, and Claude Code's own general-purpose.
//   --stop   SubagentStop: a role that ends saying a page or site blocked it (403, 차단, 못 열었다, 필터를 못 눌렀다) is sent
//            back to the next rung it has not tried: Aide's Chrome by browse → a picture of that tab. A rung counts when
//            the role's own transcript shows the call. A sign-in or a captcha that browse marked as
//            the user's step ([사용자 몫]) ends the climb. With every rung tried, the report must carry its "§사다리" line.
//            At most MAX_BACK times per role; Opus (rung ⑤) is the main's move (prompts.ts MAIN '못 할 것 같을 때').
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
  aide: (u) => `browse 도구로 ${u || "그 주소"}를 에이드 크롬 뒤 탭에 열어 (url만 주고 where는 비워). 받은 글과 칸·버튼(접근성 트리, @ref)으로 하던 일을 다시 해: 필터·탭·더 보기는 do "click @eN"으로 누르고, 다시 읽어.`,
  shot: () => `같은 손(hand)으로 browse do "screenshot"을 불러 그 사진을 Read로 열어 봐: 접근성 트리에 없던 것(그림, 캔버스, 막는 창)이 보이면 사진 속 좌표로 do "clickxy X Y"를 눌러 하던 일을 다시 해.`,
};
const LABEL = { read: "웹 읽기", aide: "에이드 크롬", shot: "화면 사진" };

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
  const tried = Object.entries(r).filter(([, v]) => v).map(([k]) => LABEL[k]).join(", ") || "없음";
  const rules = "보내기·제출·결제·가입·비밀번호 넣기는 하지 마. 로그인·캡차가 나오면 [사용자 몫]이니 browse가 적어 준 대로 부탁해. 429나 차단 화면이면 그 사이트는 멈춰.";
  if (next) return { decision: "block", reason: `${MARK} 아직 "못 했다"로 끝내지 마: 사다리 칸이 남았어. 해 본 칸: ${tried}. 다음 칸: ${NEXT[next](url)} ${rules} 끝 보고 §자세히 아래에 "§사다리 칸: 결과 → …" 한 줄을 남겨.` };
  if (!/§\s*사다리/.test(msg)) return { decision: "block", reason: `${MARK} 칸을 다 해 봤어 (${tried}). 끝 보고는 그대로 두고, §자세히 아래에 "§사다리 칸: 결과 → 칸: 결과" 한 줄만 더해서 다시 끝내 (메인이 이 줄을 보고 Opus로 올릴지 정해).` };
  return null;
}

/** the SubagentStart addition: the ladder for agents Aide did not write */
export function decideStart(input, ladderText) {
  const type = String(input?.agent_type ?? "");
  if (!ladderText || !type || type.includes(":")) return null;
  return { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: `[에이드] 이 일은 에이드가 맡겼어. 아래 사다리를 지켜.\n${ladderText}` } };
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
