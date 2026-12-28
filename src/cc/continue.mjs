// Calling the same role again to continue is only for the same job (2026-12-10, decided by the user). A PreToolUse hook, on the main's SendMessage only
// (stopguard.ts writeStopGuard). The reason for having the same role continue is that it holds the context. Even for the same role
// on the same project (the Aide Coder), if the content of the job differs (fixing payments and fixing the design), a separate session for each is better for speed, tokens and quality.
// Cases seen: the main made a considerable share of its SendMessage calls on its own, without code telling it to, and a few of them were for a different job
// (asking the Coder who was polishing an arrow to do the usage view, and the Coder who was fixing the board to do expanding the new version banner). The second one
// overwrote that Coder's not-yet-told report, so that even the tour button disappeared.
//
// Order (once an earlier step decides, that is the end. The model judgment is called only last, so as not to delay the answer):
//  1. Pass if in this turn code wrote to the main to call that role again with SendMessage: an answer to a role's question, an answer on the task board,
//     relaying a failed tour check, resuming cut-off work, sign-in finished (`SendMessage(to: "<id>")`, `역할 id: <id> … SendMessage(to: 이 id)` (role id: <id> … SendMessage(to: this id))).
//  2. Pass if that role's work was cut off (restart, limit, death): resuming cut-off work.
//  3. Block if that role has a finished report the user has not heard yet: it is queued in the inbox (inbox.json), or a tour or choice
//     question (show in asks.json) is still left in the box. Calling it again makes that report and the tour button disappear.
//  4. One call to a light model (haiku): compare that role's title, first instruction, the words it got after that, its latest report and the new message to see whether it is the same job.
//     Block if it is a different job. Measured on the 15 calls the main made on its own that day: it caught the two different jobs and passed all 13 same-job ones, 3.7 to 5.9 s per call.
//     Word overlap could not tell them apart (different jobs 0.29 and 0.33, same jobs 0.07 to 0.59). Pass if the judgment does not come or is late (10 s).
// When blocking, it returns to the main the reason, along with telling it to hand the work anew to the same role with Agent. On any error, no decision (as usual).
// Judgments are kept one line each in AIDE_HOME/logs/continue.jsonl. With VS_CONTINUE_JUDGE=0, step 4 is skipped (pass).
import { startedDirectly } from "./is-main.mjs";
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const home = (env = process.env) => resolve(String(env.AIDE_HOME || join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));
const cut = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
export const JUDGE_MS = 10_000;

/** the last n bytes of a file (the main session file is several MB) */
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

/** The text that came into the current turn from the main session file: going back from the end, past the tools the main used in this turn and their results,
 *  it collects the text from the user's side (the user's words and the notes code attached), and stops when it meets what the main said in the turn before. Role-finished notices are left out
 *  (a role having finished is not by itself a reason to continue a new job with it). */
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

/** whether code wrote in this turn to call that role again (a note such as "don't continue it" does not count, even if it wrote that id) */
export function codeNamed(text, id) {
  if (!text || !id) return false;
  if (text.includes(`SendMessage(to: "${id}")`)) return true;
  // resumeCut, sign-in finished: "역할 id: <id> · … SendMessage(to: 이 id)" (role id: <id> · … SendMessage(to: this id))
  let at = text.indexOf(id);
  while (at >= 0) { if (/SendMessage\(to: 이 id\)/.test(text.slice(at, at + 300))) return true; at = text.indexOf(id, at + 1); }
  return false;
}

/** the last line for that job in the job record (tasks.jsonl) */
export function lastTask(h, id) {
  const f = join(h, "tasks.jsonl");
  if (!existsSync(f)) return null;
  let last = null;
  for (const l of tail(f, 4_000_000).split("\n")) { if (!l.includes(id)) continue; try { const t = JSON.parse(l); if (t?.id === id) last = t; } catch {} }
  return last;
}

/** A finished report the user has not heard yet: "inbox" if it is queued in the inbox, "tour" if a tour or choice question is left in the box, "" if none */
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

/** from that role's record file: the first instruction, the words it got after that, and the latest report */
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

/** the chunks code appended to a role's instruction (task board, time taken, recent conversation verbatim) are of no use for the judgment */
export const strip = (s) => String(s ?? "")
  .replace(/\[지금 작업 보드[^\]]*\][\s\S]*?\n(?=\[(?!지금)|[^\-\[\s])/g, "")
  .replace(/\[걸리는 시간[^\]]*\][\s\S]*?\n(?=[^\-\s])/g, "")
  .replace(/\n*\[최근 대화 원문[\s\S]*$/, "").trim();

export const SYSTEM = `You sort work handed to one assistant. You get the work an assistant was given (its title, its first instruction, its latest report, what it was told since) and a new message for it. Answer same=true when the new message is about the same piece of work: refining, correcting or extending the same result or the same problem, answering its question, continuing it after a cut, doing a step its own report asked for (the user logged in, said yes), or asking about its own result or report. Answer same=false when the new message asks for a different piece of work (another feature, another screen, another bug, another topic), even in the same project or file. Short reason in Korean.`;
const SCHEMA = { type: "object", properties: { same: { type: "boolean" }, why: { type: "string" } }, required: ["same", "why"] };

export function judgePrompt(goal, rec, message) {
  return `[Title of the assigned task] ${goal || "?"}\n[First instruction]\n${cut(strip(rec.first), 1500) || "(none)"}\n[Most recent report]\n${cut(rec.report, 600) || "(none)"}\n`
    + `[Messages received since]\n${rec.later.slice(-4).map((p) => "- " + cut(strip(p), 300)).join("\n") || "(none)"}\n\n[New message]\n${cut(strip(message), 1200)}`;
}

/** one haiku call. { same, why } or null (did not come, late, error) */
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
const AGENT_ANEW = "If you need the same kind of role, assign it anew with Agent (run_in_background). A new role doesn't know about the earlier work, so include the context needed for this task in the instructions.";

/** the hook's answer (null = no decision, as usual). o: { home, env, turn: this turn's text, judge(prompt) → {same, why}|null, log: false } */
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
  // 1. a continuing call that code told it to make
  if (codeNamed(o.turn ?? turnText(String(input.transcript_path ?? "")), id)) { note("pass", "code"); return null; }
  const t = lastTask(h, id);
  if (!t) { note("pass", "unknown"); return null; } // a role not in Aide's records: don't block
  // 2. resuming cut-off work
  if (t.cut && t.answered !== "dropped") { note("pass", "cut"); return null; }
  const goal = String(t.goal ?? ""), who = `${t.role ?? "role"} · ${goal}`;
  // 3. a report not yet told
  const u = unseen(h, id);
  if (u) {
    note("deny", u, { goal });
    const what = u === "tour" ? "final report and tour" : "final report";
    return deny(`Aide: this role (${who}) has a ${what} that the user hasn't heard yet. If you call it again, that ${what}${u === "tour" ? " button" : ""} will disappear. `
      + `If the message is asking to fix that work, deliver that report first and then call the role again. If it's a different task, ${AGENT_ANEW}`);
  }
  // 4. whether it is the same job, by a light model
  if (env.VS_CONTINUE_JUDGE === "0") { note("pass", "judge off"); return null; }
  const t0 = Date.now();
  const r = await (o.judge ?? ((p) => haikuJudge(p, JUDGE_MS, env)))(judgePrompt(goal, roleRecord(String(t.session_file ?? "")), message));
  if (!r) { note("pass", "no judge", { ms: Date.now() - t0 }); return null; }
  note(r.same ? "pass" : "deny", "judge", { goal, judge: r.why, ms: Date.now() - t0 });
  if (r.same) return null;
  return deny(`Aide: not calling this role (${who}) again, because this is a different task from the one it was doing (${cut(String(r.why ?? ""), 200)}). `
    + `Calling the same role again is only for refining, fixing, or continuing the work it was doing. ${AGENT_ANEW}`);
}

if (startedDirectly(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    const out = await decideContinue(input);
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {}
}
