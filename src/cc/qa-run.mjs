// QA starts by itself, outside the main (D104: handing work to QA is an automated step held in code). Before, a coder's "QA 확인 남음" (QA check still to do) made code ask the main, in a turn of its own, to hand the
// work to QA (D94): the main still decided, and said it. Now code starts the QA role as a Claude Code process of its own
// (`claude -p --agent <pack>:qa`, the same role file the main's QA gets; measured 2026-12-15, claude 2.1: --agent takes the
// role's tools, model and instructions), the way the Career Coach's judging runs outside the main (cc/judge.ts). No main
// turn and no spoken line at the start. Its box, record and report are shown by cc/main.ts as a role's are.
//   - one QA per repository at a time: the next waits in the queue
//   - the same commit is never in two QA runs (waiting or at work), and a commit a run already reported on is not run again
//     unless QA failed it (one re-check after a fix, D94). Kept on disk, so a restart does not forget it
//   - a run that was at work when Aide stopped is started again at the next start (boot)
// Records: AIDE_HOME/work/qa-runs.json (the runs), tasks.jsonl (one line per start and end, runner "qa": src/resume.ts leaves
// it to boot here). The QA writes its verdict with verify.mjs qa --by <its run id>: the run id is its task id.
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { instructions, qaFile } from "./verify.mjs";
import { L } from "../lang.mjs";

const lines = (f) => { try { return readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }); } catch { return []; } };
export const runsFile = (h) => join(h, "work", "qa-runs.json");
/** at most this long at work: then it is stopped and told as a failure */
export const QA_MAX_MS = Number(process.env.VS_QA_MAX_MS ?? 90 * 60_000);
/** a run is started again after restarts at most this many times */
export const QA_TRIES = 3;

export function loadRuns(h) { try { const r = JSON.parse(readFileSync(runsFile(h), "utf8")); return Array.isArray(r) ? r : []; } catch { return []; } }
export function saveRuns(h, runs) {
  const f = runsFile(h);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(runs.slice(-200), null, 1));
  renameSync(`${f}.tmp`, f);
}

/** The pass criteria the user OK'd for a coder's work, as the main wrote them in its instruction: the "[통과 기준] …" (pass criteria) lines.
 *  No such line: the question the user answered ("처리한 물음", the question handled), else "" (the QA then says it has no criteria). */
export function criteriaOf(h, coder) {
  const all = lines(join(h, "tasks.jsonl"));
  const file = all.filter((t) => t.id === coder && t.session_file && existsSync(t.session_file)).pop()?.session_file;
  const own = (file ? instructions(file) : []).map((t) => String(t).split("\n[최근 대화 원문")[0]);
  const crit = own.flatMap((t) => t.split("\n").filter((l) => /^\s*\[통과 기준[^\]\n]*\]\s*\S/.test(l)).map((l) => l.trim()));
  if (crit.length) return [...new Set(crit)].join("\n");
  for (const t of own) for (const m of t.matchAll(/^\s*(?:§\s*)?처리한 물음\s*[::]\s*(.+)$/gm)) {
    for (const id of m[1].match(/\ba[0-9a-f]{16}\b/g) ?? []) {
      const r = [...all].reverse().find((x) => x.id === id && x.reply?.answer)?.reply;
      if (r) return `[통과 기준] (question the user answered with "${r.answer}") ${r.question}`;
    }
  }
  return "";
}

/** The QA role's file in the plugin folder Aide builds (packs.ts buildPlugins): the one whose card names this repository.
 *  -> { agent: "<plugin>:qa", file } or null */
export function qaAgentFor(plugRoot, repo) {
  let ids = []; try { ids = readdirSync(plugRoot); } catch { return null; }
  for (const id of ids) {
    const file = join(plugRoot, id, "agents", "qa.md");
    let body = ""; try { body = readFileSync(file, "utf8"); } catch { continue; }
    const named = /\[이 (?:프로젝트|팩)의 저장소\]\s*([^\n]+)/.exec(body)?.[1] ?? "";
    if (named.split(/,\s*/).map((r) => r.trim()).includes(repo)) return { agent: `${id}:qa`, file };
  }
  return null;
}

/** What the QA is told: the criteria as they are, the repository (and the branch folder), the commits, the coder's task id,
 *  and its own id for the verdict. Never the builder's talk or its explanations (D89). */
export function qaPrompt(job) {
  const where = job.tree ? `${job.repo} (run it in the branch folder ${job.tree}: these commits are not on main yet)` : job.repo;
  return [
    "[모드: 보통]",
    job.criteria || "[통과 기준] (not found by the code: the instructions contain no criteria the user OK'd. Do not judge; say so in the end report)",
    `Repository: ${where}`,
    `Commits to check: ${job.shas.map((s, i) => `${s.slice(0, 7)} ${String(job.subjects?.[i] ?? "").slice(0, 70)}`.trim()).join("; ")}`,
    `Coder's task id: ${job.coder}`,
    `Your agent id: ${job.id} (write this exactly as is in --by of the verdict command)`,
    ...(job.late ? ["This commit was saved after the currently running Aide started: if a criterion only shows after the code is restarted, do not record it as a fail; write '다시 켜야 확인할 수 있음' (can only be checked after a restart) in the end report."] : []),
    "Aide's code started this QA on its own, outside the main conversation. Write the end report as usual: the code shows your box and report to the user.",
  ].join("\n");
}

/** The command line of one QA run (cwd: the branch folder or the repository). */
export function qaArgs(o) {
  return ["-p", "--agent", o.agent, "--plugin-dir", o.plugRoot, "--output-format", "stream-json", "--verbose",
    "--setting-sources", "", "--session-id", o.session,
    ...(o.mcpUrl ? ["--mcp-config", JSON.stringify({ mcpServers: { aide: { type: "http", url: o.mcpUrl, alwaysLoad: true } } })] : []),
    "--permission-mode", "default", ...(o.mcpUrl ? ["--permission-prompt-tool", "mcp__aide__permit"] : []),
    ...[...new Set(o.addDirs ?? [])].flatMap((d) => ["--add-dir", d]),
    "--allowedTools", "mcp__aide", "Bash", "Read", "Glob", "Grep", "WebSearch", "WebFetch"];
}

/** The verdict a QA run wrote (verify.mjs qa --by <its id>), and how many fails the coder's work has. -> { verdict?, fails } */
export function verdictOf(h, id, coder) {
  const all = lines(qaFile(h)).filter((r) => r.kind === "verdict");
  return { verdict: all.filter((r) => r.by === id).pop()?.verdict, fails: all.filter((r) => r.task === coder && r.verdict === "fail").length };
}

const newId = () => `a${randomBytes(8).toString("hex")}`; // the shape of a role's agent id: the rest of Aide reads it as one
const failedSince = (h, sha, at) => lines(qaFile(h)).some((r) => r.kind === "verdict" && r.verdict === "fail" && (r.commits ?? []).includes(sha) && String(r.at ?? "") >= at);
const pidAlive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch { return false; } };

/**
 * d: home() (AIDE_HOME), start(job) → a child process (stdout of stream-json lines, on "close" / "error", kill) or throws;
 * onStart(job), onTool(job, name, input), onEnd(job, { ok, report, why }), log(line). Tests: alive(pid), kill(pid), now().
 */
export class QaRunner {
  constructor(d) { this.d = d; this.kids = new Map(); this.stopping = false; }
  get h() { return this.d.home(); }
  runs() { return loadRuns(this.h); }
  running() { return loadRuns(this.h).filter((r) => r.status === "running"); }

  /** A coder's report named commits for QA (verify.mjs qaHandoff's go). -> { queued: [runs], skipped: [shas] } */
  add({ coder, coderRole, go }) {
    const h = this.h, runs = loadRuns(h), skipped = [], byRepo = new Map();
    for (const c of go ?? []) {
      const busy = runs.some((r) => r.shas.includes(c.sha) && (r.status === "queued" || r.status === "running"));
      const told = runs.some((r) => r.shas.includes(c.sha) && r.status === "done" && !failedSince(h, c.sha, r.at));
      if (busy || told) { skipped.push(c.sha); continue; }
      const k = `${c.repo}\n${c.tree ?? ""}`;
      if (!byRepo.has(k)) byRepo.set(k, []);
      byRepo.get(k).push(c);
    }
    const queued = [];
    for (const cs of byRepo.values()) {
      const job = { id: newId(), repo: cs[0].repo, ...(cs[0].tree ? { tree: cs[0].tree } : {}), shas: cs.map((c) => c.sha), subjects: cs.map((c) => c.subject ?? ""),
        coder, coderRole, late: cs.some((c) => c.late), criteria: criteriaOf(h, coder), status: "queued", at: new Date(this.d.now?.() ?? Date.now()).toISOString(), tries: 0 };
      runs.push(job); queued.push(job);
    }
    if (queued.length) saveRuns(h, runs);
    for (const j of queued) this.d.log?.(`  (QA auto-start queued: ${coderRole}'s commit ${j.shas.map((s) => s.slice(0, 7)).join(", ")} · ${j.repo})`);
    this.pump();
    return { queued, skipped };
  }

  /** Starts the oldest waiting run of each repository that has none at work. */
  pump() {
    if (this.stopping) return;
    const runs = loadRuns(this.h);
    const busy = new Set(runs.filter((r) => r.status === "running").map((r) => r.repo));
    const go = [];
    for (const r of runs) if (r.status === "queued" && !busy.has(r.repo)) { busy.add(r.repo); go.push(r); }
    for (const r of go) this.launch(r);
  }

  /** At Aide's start: a run that was at work is started again (its old process, if still there, is stopped first: its output
   *  went to the Aide that is gone). Waiting runs start too. */
  boot() {
    const h = this.h, runs = loadRuns(h), alive = this.d.alive ?? pidAlive, ended = [];
    for (const r of runs) if (r.status === "running") {
      if (r.pid && alive(r.pid)) try { (this.d.kill ?? ((p) => process.kill(p, "SIGTERM")))(r.pid); } catch {}
      r.tries = (r.tries ?? 0) + 1; delete r.pid;
      if (r.tries >= QA_TRIES) { r.status = "failed"; r.why = L(`에이드가 다시 켜질 때마다 끊겨 ${r.tries}번 멈춤`, `stopped ${r.tries} times, each time Aide restarted`); ended.push(r); continue; }
      r.status = "queued"; r.restarted = true;
      this.d.log?.(`  (QA restarting: QA that was working when Aide restarted · ${r.repo} ${r.shas.map((s) => s.slice(0, 7)).join(", ")})`);
    }
    saveRuns(h, runs);
    for (const r of ended) this.d.onEnd?.(r, { ok: false, report: "", why: r.why });
    this.pump();
  }

  update(id, patch) {
    const h = this.h, runs = loadRuns(h), r = runs.find((x) => x.id === id);
    if (!r) return null;
    Object.assign(r, patch); saveRuns(h, runs);
    return r;
  }

  launch(job) {
    const session = randomUUID();
    let kid = null, why = "";
    // marked at work before it starts: a pump from its own failure below does not start it twice
    const r0 = this.update(job.id, { status: "running", session, startedAt: this.d.now?.() ?? Date.now() }) ?? { ...job, session };
    try { kid = this.d.start(r0); } catch (e) { why = String(e?.message ?? e); }
    if (!kid) {
      const r = this.update(job.id, { status: "failed", why: why || L("QA를 시작하지 못함", "QA did not start") }) ?? { ...r0, status: "failed", why };
      try { this.d.onEnd?.(r, { ok: false, report: "", why: r.why }); } catch {}
      return this.pump();
    }
    const r = this.update(job.id, { pid: kid.pid, ...(kid.cwd ? { cwd: kid.cwd } : {}), ...(kid.agent ? { agent: kid.agent } : {}) }) ?? r0;
    this.kids.set(job.id, kid);
    try { this.d.onStart?.(r); } catch (x) { this.d.log?.(`  (QA start display error: ${x?.message ?? x})`); }
    let report = "", last = "", errored = "", ended = false;
    const timer = setTimeout(() => { errored = L(`${Math.round(QA_MAX_MS / 60000)}분 안에 끝나지 않아 멈춤`, `stopped: not done within ${Math.round(QA_MAX_MS / 60000)} min`); try { kid.kill?.(); } catch {} }, QA_MAX_MS);
    timer.unref?.();
    let reading = Promise.resolve();
    if (kid.stdout) reading = new Promise((done) => {
      const rl = createInterface({ input: kid.stdout });
      rl.on("line", (l) => {
        let e; try { e = JSON.parse(l); } catch { return; }
        if (e.type === "assistant" && !e.parent_tool_use_id) for (const c of e.message?.content ?? []) {
          if (c.type === "text" && c.text?.trim()) last = c.text;
          if (c.type === "tool_use") try { this.d.onTool?.(r, String(c.name).split("__").pop(), c.input); } catch {}
        }
        if (e.type === "result") { report = String(e.result ?? "") || last; if (e.is_error) errored = report || String(e.subtype ?? "error"); }
      });
      rl.on("close", done);
    });
    const end = (code, err) => {
      if (ended) return; ended = true;
      clearTimeout(timer);
      this.kids.delete(job.id);
      // Aide is stopping under it: left "running" on disk, started again by the next start's boot
      if (this.stopping) return;
      const text = report || last;
      const ok = !errored && !err && !!text.trim() && !code;
      const why = ok ? undefined : String(errored || err || (code ? L(`끝 코드 ${code}`, `exit code ${code}`) : L("끝 보고 없음", "no end report"))).slice(0, 300);
      const done = this.update(job.id, { status: ok ? "done" : "failed", ...(why ? { why } : {}), ms: (this.d.now?.() ?? Date.now()) - (r.startedAt ?? 0) }) ?? r;
      try { this.d.onEnd?.(done, { ok, report: text, why }); } catch (x) { this.d.log?.(`  (QA end handling error: ${x?.message ?? x})`); }
      this.pump();
    };
    kid.on?.("close", (code, signal) => { void reading.then(() => {
      // stopped by a signal that was not its time limit: most often Aide itself going down (a restart). Written down only if
      // Aide is still here a few seconds later; otherwise it stays "running" and the next start's boot starts it again.
      if (signal && !errored && !report) { const t = setTimeout(() => end(code ?? 1, L(`신호 ${signal}로 멈춤`, `stopped by signal ${signal}`)), this.d.signalWaitMs ?? 5000); t.unref?.(); return; }
      end(code);
    }); }); // after its last line was read
    kid.on?.("error", (e) => end(1, String(e?.message ?? e)));
  }

  /** Aide is stopping: runs at work stay "running" on disk and are started again at the next start (boot) */
  stop() { this.stopping = true; for (const k of this.kids.values()) try { k.kill?.(); } catch {} }
}

/** The real start: `claude -p --agent <pack>:qa` in the branch folder (or the repository), the instruction on stdin.
 *  o: plugRoot, home, bin, mcpUrl(job), addDirs, spawn (tests). */
export function startQaProcess(job, o) {
  const found = qaAgentFor(o.plugRoot, job.repo);
  if (!found) throw new Error(`QA role file not found (${o.plugRoot}, ${job.repo})`);
  const cwd = job.tree && existsSync(job.tree) ? job.tree : job.repo;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_|CLAUDECODE)/.test(k)));
  // VS_MAIN_SHELL_MS=0: the hook that moves the main's long shell commands to the background (background.mjs) leaves the QA's
  // alone (a session started with --agent has no agent_id in its hook input, like the main)
  const kid = (o.spawn ?? nodeSpawn)(o.bin ?? "claude", qaArgs({ agent: found.agent, plugRoot: o.plugRoot, session: job.session, mcpUrl: o.mcpUrl?.(job), addDirs: [job.repo, ...(job.tree ? [job.tree] : []), ...(o.addDirs ?? [])] }),
    { cwd, env: { ...env, CLAUDE_CODE_ENTRYPOINT: "aide", AIDE_HOME: o.home, VS_MAIN_SHELL_MS: "0", MCP_TOOL_TIMEOUT: "900000" }, stdio: ["pipe", "pipe", "pipe"] });
  kid.stdin?.on?.("error", () => {});
  kid.stdin?.end?.(qaPrompt(job));
  kid.cwd = cwd; kid.agent = found.agent;
  return kid;
}

/** where Claude Code keeps a session's conversation, for a session opened in cwd */
export const sessionFileOf = (cwd, id) => join(homedir(), ".claude", "projects", String(cwd).replace(/[^A-Za-z0-9]/g, "-"), `${id}.jsonl`);
