// PreToolUse hook on Agent (stopguard.ts writeStopGuard): the main never waits in front for a role (2026-12-07, D48).
// Rule: 메인은 오래 걸리는 일을 직접 하지 않는다
// The main once waited in front for a docs check (Agent without run_in_background) and nothing else could be heard.
// So every Agent call of the main runs in the background: the hook adds run_in_background: true (updatedInput). Inside a
// subagent (agent_id in the hook input) it decides nothing. stdin: Claude Code's hook input. Any error: no decision.
// The main's shell commands too (D49, the user picked 30 s): a main Bash call gets a timeout of at most 30 s. Claude Code
// (measured 2.1.337) does not kill a command at its timeout: it moves it to the background, it keeps running, and its end
// comes back as a notification. So a build or a commit is never cut; the main is free again after 30 s. Roles are untouched.
import { startedDirectly } from "./is-main.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** how long a main shell command runs in front before Claude Code moves it to the background (VS_MAIN_SHELL_MS, 0 = off) */
export const shellMs = (env = process.env) => (env.VS_MAIN_SHELL_MS ? Number(env.VS_MAIN_SHELL_MS) : 30_000);

/** the hook's answer for one input, or null (no decision) */
export function decide(input, env = process.env) {
  if (!input || input.agent_id) return null;
  if (input.tool_name === "Bash") {
    const ti = input.tool_input ?? {}, ms = shellMs(env);
    if (!(ms > 0) || ti.run_in_background === true || (Number(ti.timeout) > 0 && Number(ti.timeout) <= ms)) return null;
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow",
      permissionDecisionReason: `Aide: the main's command moves to the background after ${Math.round(ms / 1000)} s (it is not stopped).`,
      updatedInput: { ...ti, timeout: ms } } };
  }
  if (env.VS_MAIN_WAITS === "1") return null; // the old way back (cc/main.ts MAIN_WAITS)
  if (input.tool_name !== "Agent") return null;
  const ti = input.tool_input ?? {};
  if (ti.run_in_background === true) return null;
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow",
    permissionDecisionReason: "Aide: the main never waits in front for a role; this one runs in the background.",
    updatedInput: { ...ti, run_in_background: true } } };
}

/** 작업 보드 (D56, workboard.mjs): 메인이 역할에게 일을 맡기는 순간, 사용자 말 그대로 '말한 것' 카드를 적고, 지시 첫머리에
 *  지금 보드(다른 일, 커밋 안 한 변경)를 붙인다. 역할은 다른 역할이나 데스크톱 세션의 일을 알 길이 없었다. 볼 것이 없거나
 *  어떤 오류든 out 그대로 (일을 막지 않는다). board: 시험에서 보드 글을 넣어 볼 때.
 *  보드 아래에 그 역할의 걸리는 시간 기록 한 줄(durations.mjs, 2026-12-09)도 붙인다: 예상을 사람 시절 기준이 아니라 기록으로.
 *  time: 시험에서 넣어 볼 때 (board를 넣었으면 기본은 없음). */
export async function withBoard(input, out, board = null, time = null) {
  try {
    if (!input || input.agent_id || input.tool_name !== "Agent") return out;
    const ti = out?.hookSpecificOutput?.updatedInput ?? input.tool_input ?? {};
    if (typeof ti.prompt !== "string" || ti.prompt.includes("[지금 작업 보드") || ti.prompt.includes("[걸리는 시간")) return out;
    const wb = await import("./workboard.mjs");
    const h = wb.aideHome();
    wb.note(h, { kind: "said", call: input.tool_use_id ?? "", role: String(ti.subagent_type ?? "").split(":")[1] ?? "", type: ti.subagent_type ?? "", desc: String(ti.description ?? "").slice(0, 120), words: wb.wordsOf(ti.prompt) });
    let took = time ?? "";
    if (time === null && board === null) try { took = (await import("./durations.mjs")).promptBlock(h, ti.subagent_type); } catch {}
    const block = (board ?? wb.promptBlock(wb.board({ home: h }), wb.roleRepos(h, ti.subagent_type))) + took;
    if (!block) return out;
    const prompt = /^\[모드:[^\]]*\]\n/.test(ti.prompt) ? ti.prompt.replace(/^(\[모드:[^\]]*\]\n)/, `$1${block}\n`) : `${block}\n${ti.prompt}`;
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow",
      permissionDecisionReason: out?.hookSpecificOutput?.permissionDecisionReason ?? "Aide: the role gets the work board.",
      updatedInput: { ...ti, prompt } } };
  } catch { return out; }
}

/** 최근 대화 원문 (2026-12-10, D80): 메인이 역할에게 맡기는 순간, 지시 끝에 메인 세션에서 사용자와 나눈 말 그대로(흐름 기록의
 *  들은 말·한 말·맡김 줄)와 메인 세션 파일 경로를 코드가 붙인다. 메인이 대화를 줄여 옮기다 맥락이 빠지던 것을 막는다.
 *  흐름 기록: AIDE_HOME/me/sessions/<MM-DD>-<id8>/flow.jsonl (cc/flow.ts). 없거나 어떤 오류든 out 그대로. */
export const TALK_HEAD = "[최근 대화 원문";
export function talkBlock(input, o = {}) {
  const id = String(input?.session_id ?? ""), home = o.home ?? resolve(String(process.env.AIDE_HOME || join(homedir(), ".aide")));
  if (!/^[0-9a-f]{8}/.test(id)) return "";
  let lines = [];
  for (const dir of [join(home, "me", "sessions"), join(home, "sessions")]) {
    try {
      const d = readdirSync(dir).filter((x) => x.endsWith("-" + id.slice(0, 8))).sort().pop();
      if (d && existsSync(join(dir, d, "flow.jsonl"))) { lines = readFileSync(join(dir, d, "flow.jsonl"), "utf8").split("\n"); break; }
    } catch {}
  }
  const said = [];
  for (const l of lines) {
    if (!/"type":"(heard|say|role)"/.test(l)) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    const t = String(e.type === "role" ? e.title ?? e.text ?? "" : e.text ?? "").replace(/\s+/g, " ").trim();
    if (!t) continue;
    const cut = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
    said.push(e.type === "heard" ? `사용자: ${cut(t, 700)}` : e.type === "say" ? `에이드: ${cut(t, 500)}` : `  (맡김 ${e.role ?? ""}: ${cut(t, 160)})`);
  }
  const n = o.turns ?? 14, max = o.max ?? 5000;
  let pick = said.slice(-n);
  while (pick.length > 1 && pick.join("\n").length > max) pick = pick.slice(1);
  const path = String(input?.transcript_path ?? "");
  if (!pick.length && !path) return "";
  return `\n\n${TALK_HEAD} · 코드가 붙임: 메인 세션에서 사용자와 나눈 말 그대로, 마지막 ${pick.length}줄]\n${pick.join("\n") || "(아직 없음)"}`
    + (path ? `\n[메인 세션 대화 전체] ${path} (더 앞이나 도구 결과가 필요하면 read_session으로)` : "");
}
export function withTalk(input, out, o = {}) {
  try {
    if (!input || input.agent_id || input.tool_name !== "Agent") return out;
    const ti = out?.hookSpecificOutput?.updatedInput ?? input.tool_input ?? {};
    if (typeof ti.prompt !== "string" || ti.prompt.includes(TALK_HEAD)) return out;
    const block = talkBlock(input, o);
    if (!block) return out;
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow",
      permissionDecisionReason: out?.hookSpecificOutput?.permissionDecisionReason ?? "Aide: the role gets the recent conversation.",
      updatedInput: { ...ti, prompt: ti.prompt + block } } };
  } catch { return out; }
}

if (startedDirectly(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    // English mode: a role job titled in Korean is turned down before anything else (en-guard.mjs, 2026-12-18)
    const no = (await import("../en-guard.mjs")).agentTitleCheck(input);
    if (no) { process.stdout.write(JSON.stringify(no)); process.exit(0); }
    const out = withTalk(input, await withBoard(input, decide(input)));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {}
}
