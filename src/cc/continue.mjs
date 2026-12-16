// 같은 역할을 이어 부르는 것은 같은 일일 때만 (2026-12-10, 사용자가 정함). PreToolUse 훅, 메인의 SendMessage에만
// (stopguard.ts writeStopGuard). 같은 역할에게 이어 시키는 까닭은 그 역할이 맥락을 갖고 있어서다. 같은 프로젝트의 같은
// 역할(에이드 Coder)이어도 일의 내용이 다르면(결제 고치기와 디자인 고치기) 따로 세션을 갖는 것이 속도·토큰·품질 모두 낫다.
// 본 사례: 메인이 SendMessage의 상당수를 코드가 시키지 않고 스스로 했고, 그중 몇 번은 다른 일이었다
// (화살표 다듬던 Coder에게 사용량 보기, 보드 고치던 Coder에게 새 버전 띠 펼치기). 둘째는 그 Coder의 아직 안 들려준
// 보고를 덮어 둘러보기 버튼까지 사라지게 했다.
//
// 차례 (앞에서 정해지면 끝. 모델 판정은 마지막에만 불러 답을 늦추지 않는다):
//  1. 이번 차례에 코드가 메인에게 그 역할을 SendMessage로 이어 부르라고 적었으면 통과: 역할 물음의 답, 작업 보드의 답,
//     둘러보기 점검 실패 전달, 끊긴 일 이어 하기, 로그인 끝 (`SendMessage(to: "<id>")`, `역할 id: <id> … SendMessage(to: 이 id)`).
//  2. 그 역할의 일이 끊긴 것(다시 켜기, 한도, 죽음)이면 통과: 끊긴 일 이어 하기.
//  3. 그 역할에 아직 사용자가 듣지 않은 끝 보고가 있으면 막음: 대기함(inbox.json)에 줄 서 있거나, 상자에 둘러보기·선택
//     물음(asks.json의 show)이 남아 있다. 이어 부르면 그 보고와 둘러보기 버튼이 사라진다.
//  4. 가벼운 모델(haiku) 한 번: 그 역할의 제목, 처음 지시, 그 뒤 받은 말, 가장 최근 보고와 새 메시지를 견줘 같은 일인지.
//     다른 일이면 막음. 그날 메인이 스스로 한 15건 실측: 다른 일 둘을 잡고 같은 일 13건을 다 통과, 한 번 3.7~5.9초.
//     낱말 겹침으로는 가를 수 없었다 (다른 일 0.29·0.33, 같은 일 0.07~0.59). 판정이 안 오거나 늦으면(10초) 통과.
// 막을 때는 메인에게 이유와 함께 같은 역할을 Agent로 새로 맡기라고 돌려준다. 어떤 오류든 결정 없음(평소대로).
// 판정은 AIDE_HOME/logs/continue.jsonl에 한 줄씩 남는다. VS_CONTINUE_JUDGE=0이면 4를 건너뛴다(통과).
import { startedDirectly } from "./is-main.mjs";
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const home = (env = process.env) => resolve(String(env.AIDE_HOME || join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));
const cut = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
export const JUDGE_MS = 10_000;

/** 파일 끝 n바이트 (메인 세션 파일은 수 MB) */
function tail(path, n) {
  const fd = openSync(path, "r");
  try { const size = fstatSync(fd).size, len = Math.min(size, n), buf = Buffer.alloc(len); readSync(fd, buf, 0, len, size - len); return buf.toString("utf8"); }
  finally { closeSync(fd); }
}
function head(path, n) {
  const fd = openSync(path, "r");
  try { const b = Buffer.alloc(n); const got = readSync(fd, b, 0, n, 0); return b.toString("utf8", 0, got); }
  finally { closeSync(fd); }
}
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "");

/** 메인 세션 파일에서 지금 차례에 들어온 글: 끝에서 거슬러 올라가며, 메인이 이 차례에 쓴 도구와 결과를 지나
 *  사용자 쪽 글(사용자 말과 코드가 붙인 안내)을 모으고, 그 앞 차례의 메인 말을 만나면 멈춘다. 역할 끝 알림은 뺀다
 *  (역할이 끝났다는 것만으로 새 일을 이어 줄 까닭이 되지 않는다). */
export function turnText(transcript) {
  if (!transcript || !existsSync(transcript)) return "";
  const lines = tail(transcript, 1_500_000).split("\n");
  const got = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    let e; try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e.isSidechain) continue;
    if (e.type === "assistant") { if (got.length) break; continue; }
    if (e.type !== "user") continue;
    const t = textOf(e.message?.content).replace(/<task-notification>[\s\S]*?<\/task-notification>/g, "");
    if (t.trim()) got.unshift(t);
  }
  return got.join("\n");
}

/** 코드가 이번 차례에 그 역할을 이어 부르라고 적었는지 (그 id를 적었어도 "이어서 하지 마" 같은 안내는 아니다) */
export function codeNamed(text, id) {
  if (!text || !id) return false;
  if (text.includes(`SendMessage(to: "${id}")`)) return true;
  // resumeCut, 로그인 끝: "역할 id: <id> · … SendMessage(to: 이 id)"
  let at = text.indexOf(id);
  while (at >= 0) { if (/SendMessage\(to: 이 id\)/.test(text.slice(at, at + 300))) return true; at = text.indexOf(id, at + 1); }
  return false;
}

/** 일 기록(tasks.jsonl)에서 그 일의 마지막 줄 */
export function lastTask(h, id) {
  const f = join(h, "tasks.jsonl");
  if (!existsSync(f)) return null;
  let last = null;
  for (const l of tail(f, 4_000_000).split("\n")) { if (!l.includes(id)) continue; try { const t = JSON.parse(l); if (t?.id === id) last = t; } catch {} }
  return last;
}

/** 사용자가 아직 듣지 않은 끝 보고: 대기함에 줄 서 있으면 "inbox", 상자에 둘러보기·선택 물음이 남았으면 "tour", 없으면 "" */
export function unseen(h, id) {
  try {
    const inbox = JSON.parse(readFileSync(join(h, "work", "inbox.json"), "utf8"));
    if (Array.isArray(inbox) && inbox.some((x) => x?.task === id)) return "inbox";
  } catch {}
  try {
    const asks = JSON.parse(readFileSync(join(h, "work", "asks.json"), "utf8"));
    const item = (asks?.items ?? []).find((x) => Array.isArray(x) && x[0] === id)?.[1];
    if (item?.show) return "tour";
  } catch {}
  return "";
}

/** 그 역할의 기록 파일에서 처음 지시, 그 뒤 받은 말, 가장 최근 보고 */
export function roleRecord(sessionFile) {
  const out = { first: "", later: [], report: "" };
  if (!sessionFile || !existsSync(sessionFile)) return out;
  try { out.first = textOf(JSON.parse(head(sessionFile, 400_000).split("\n", 1)[0]).message?.content); } catch {}
  for (const l of tail(sessionFile, 3_000_000).split("\n")) {
    if (!l.startsWith("{")) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    const t = textOf(e.message?.content);
    if (!t.trim()) continue;
    if (e.type === "assistant") out.report = t;
    else if (e.type === "user" && t !== out.first && !t.startsWith("<task-notification>")) out.later.push(t);
  }
  out.report = out.report.split("§")[0].trim();
  return out;
}

/** 역할 지시에 코드가 붙인 덩이(작업 보드, 걸리는 시간, 최근 대화 원문)는 판정에 쓸모없다 */
export const strip = (s) => String(s ?? "")
  .replace(/\[지금 작업 보드[^\]]*\][\s\S]*?\n(?=\[(?!지금)|[^\-\[\s])/g, "")
  .replace(/\[걸리는 시간[^\]]*\][\s\S]*?\n(?=[^\-\s])/g, "")
  .replace(/\n*\[최근 대화 원문[\s\S]*$/, "").trim();

export const SYSTEM = `You sort work handed to one assistant. You get the work an assistant was given (its title, its first instruction, its latest report, what it was told since) and a new message for it. Answer same=true when the new message is about the same piece of work: refining, correcting or extending the same result or the same problem, answering its question, continuing it after a cut, doing a step its own report asked for (the user logged in, said yes), or asking about its own result or report. Answer same=false when the new message asks for a different piece of work (another feature, another screen, another bug, another topic), even in the same project or file. Short reason in Korean.`;
const SCHEMA = { type: "object", properties: { same: { type: "boolean" }, why: { type: "string" } }, required: ["same", "why"] };

export function judgePrompt(goal, rec, message) {
  return `[맡은 일 제목] ${goal || "?"}\n[처음 지시]\n${cut(strip(rec.first), 1500) || "(없음)"}\n[가장 최근 보고]\n${cut(rec.report, 600) || "(없음)"}\n`
    + `[그 뒤 받은 말]\n${rec.later.slice(-4).map((p) => "- " + cut(strip(p), 300)).join("\n") || "(없음)"}\n\n[새 메시지]\n${cut(strip(message), 1200)}`;
}

/** haiku 한 번. { same, why } 또는 null (안 옴, 늦음, 오류) */
export function haikuJudge(prompt, ms = JUDGE_MS, env = process.env) {
  return new Promise((res) => {
    let done = false;
    const end = (v) => { if (!done) { done = true; res(v); } };
    try {
      const childEnv = { ...env }; delete childEnv.CLAUDECODE; delete childEnv.CLAUDE_CODE_ENTRYPOINT;
      const p = spawn(env.VS_CLAUDE_BIN || "claude", ["-p", "--model", env.VS_CONTINUE_MODEL || "haiku", "--output-format", "json", "--system-prompt", SYSTEM,
        "--json-schema", JSON.stringify(SCHEMA), "--tools", "", "--setting-sources", "", "--strict-mcp-config"], { cwd: homedir(), env: childEnv, stdio: ["pipe", "pipe", "ignore"] });
      const timer = setTimeout(() => { try { p.kill(); } catch {} end(null); }, ms);
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("error", () => { clearTimeout(timer); end(null); });
      p.on("close", () => { clearTimeout(timer); try { const r = JSON.parse(out).structured_output; end(typeof r?.same === "boolean" ? r : null); } catch { end(null); } });
      p.stdin.on("error", () => {});
      p.stdin.end(prompt);
    } catch { end(null); }
  });
}

const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
const AGENT_ANEW = "같은 역할이 필요하면 Agent로 새로 맡겨(run_in_background). 새 역할은 앞 일을 모르니 지시에 이번 일에 필요한 맥락을 적어.";

/** 훅의 답 (null = 결정 없음, 평소대로). o: { home, env, turn: 이번 차례 글, judge(prompt) → {same, why}|null, log: false } */
export async function decideContinue(input, o = {}) {
  if (!input || input.agent_id || input.tool_name !== "SendMessage") return null;
  const ti = input.tool_input ?? {}, id = String(ti.to ?? ti.recipient ?? "");
  const message = String(ti.message ?? ti.content ?? "");
  if (!id) return null;
  const env = o.env ?? process.env, h = o.home ?? home(env);
  const note = (decision, why, extra = {}) => {
    if (o.log === false) return;
    try { mkdirSync(join(h, "logs"), { recursive: true }); appendFileSync(join(h, "logs", "continue.jsonl"), JSON.stringify({ at: new Date().toISOString(), to: id, decision, why, ...extra }) + "\n"); } catch {}
  };
  // 1. 코드가 시킨 이어 부르기
  if (codeNamed(o.turn ?? turnText(String(input.transcript_path ?? "")), id)) { note("pass", "code"); return null; }
  const t = lastTask(h, id);
  if (!t) { note("pass", "unknown"); return null; } // 에이드 기록에 없는 역할: 막지 않는다
  // 2. 끊긴 일 이어 하기
  if (t.cut && t.answered !== "dropped") { note("pass", "cut"); return null; }
  const goal = String(t.goal ?? ""), who = `${t.role ?? "역할"} · ${goal}`;
  // 3. 아직 안 들려준 보고
  const u = unseen(h, id);
  if (u) {
    note("deny", u, { goal });
    const what = u === "tour" ? "끝 보고와 둘러보기" : "끝 보고";
    return deny(`Aide: 이 역할(${who})에는 사용자가 아직 듣지 않은 ${what}가 있어. 이어 부르면 그 ${what}${u === "tour" ? " 버튼" : ""}이 사라져. `
      + `그 일을 고치라는 말이면 그 보고를 먼저 들려준 뒤에 이어 불러. 다른 일이면 ${AGENT_ANEW}`);
  }
  // 4. 같은 일인지 가벼운 모델로
  if (env.VS_CONTINUE_JUDGE === "0") { note("pass", "judge off"); return null; }
  const t0 = Date.now();
  const r = await (o.judge ?? ((p) => haikuJudge(p, JUDGE_MS, env)))(judgePrompt(goal, roleRecord(String(t.session_file ?? "")), message));
  if (!r) { note("pass", "no judge", { ms: Date.now() - t0 }); return null; }
  note(r.same ? "pass" : "deny", "judge", { goal, judge: r.why, ms: Date.now() - t0 });
  if (r.same) return null;
  return deny(`Aide: 이 역할(${who})이 하던 일과 다른 일이라 이어 부르지 않아 (${cut(String(r.why ?? ""), 200)}). `
    + `같은 역할을 이어 부르는 것은 그 역할이 하던 일을 다듬거나 고치거나 이어 갈 때뿐이야. ${AGENT_ANEW}`);
}

if (startedDirectly(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    const out = await decideContinue(input);
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {}
}
