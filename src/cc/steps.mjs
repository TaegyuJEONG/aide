// Every role's work is cut into steps (2026-12-09, the user asked for this). Roles have no todo tool (their tools: Bash, Read, Write …), so the list is this
// one command, and code does the rest:
//   node steps.mjs set  --task ID --role aide:coder --step "…" --step "…" --step "…"   (3 to 8; step 1 starts)
//   node steps.mjs done --task ID --n 2 [--out "…"]                                   (ends step 2, step 3 starts)
//   node steps.mjs show --task ID
// gate(): a role's first change (a changing Bash, Edit, Write) without steps is turned down (stopguard.mjs, workboard.mjs).
// Each start writes down the git state of the role's repositories; each end writes what changed during the step. So a step cut
// in the middle is done again from a known state, and a new role gets the finished steps instead of a whole transcript.
// Writes: AIDE_HOME/work/board/notes.jsonl, kinds "steps" and "step".
import { startedDirectly } from "./is-main.mjs";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changing } from "./changing.mjs";
import { mins, stepEstimate } from "./durations.mjs";
import { L } from "../lang.mjs";

export const SCRIPT = fileURLToPath(import.meta.url);
export const aideHome = (env = process.env) => resolve(String(env.AIDE_HOME || join(homedir(), ".aide")).replace(/^~(?=\/|$)/, homedir()));
export const MIN_STEPS = 3, MAX_STEPS = 8;
/** runtime files: not part of anyone's work (as in workboard.mjs) */
const NOISE = /(^|\/)\.DS_Store$|\.log$|^data\/|(^|\/)__pycache__\/|\.pyc$/;
const notesFile = (h) => join(h, "work", "board", "notes.jsonl");
const tilde = (p) => String(p).replace(/^~(?=\/|$)/, homedir());

export function readSteps(h, task) {
  let text = ""; try { text = readFileSync(notesFile(h), "utf8"); } catch { return []; }
  const out = [];
  for (const l of text.split("\n")) {
    if (!l.includes('"step')) continue;
    try { const n = JSON.parse(l); if ((n.kind === "steps" || n.kind === "step") && (!task || n.task === task)) out.push(n); } catch {}
  }
  return out;
}
function write(h, n, now) {
  mkdirSync(join(h, "work", "board"), { recursive: true });
  appendFileSync(notesFile(h), JSON.stringify({ at: new Date(now ?? Date.now()).toISOString(), ...n }) + "\n");
}

// ── the role and its repositories ────────────────────────────────────────────────────────────────
/** the role's agent file ("aide:coder" → AIDE_HOME/plugins/aide/agents/coder.md), or "" */
function agentFile(h, agentType) {
  const [plugin, role] = String(agentType ?? "").split(":");
  if (!plugin || !role || /[/.]/.test(plugin + role)) return "";
  try { return readFileSync(join(h, "plugins", plugin, "agents", `${role}.md`), "utf8"); } catch { return ""; }
}
/** an Aide role that can run the command (it has Bash). Other subagents (think, Explore, a role without a shell) are not asked. */
export function asksSteps(h, agentType) { return /^tools:.*\bBash\b/m.test(agentFile(h, agentType)); }

export function reposOf(h, agentType) {
  const m = agentFile(h, agentType).match(/\[이 (?:팩|프로젝트)의 저장소\]\s*([^\n]+)/);
  let list = m ? m[1].split(/,\s*/) : [];
  if (!list.length) {
    let ids = []; try { ids = readdirSync(join(h, "projects")); } catch {}
    for (const id of ids) { try { list.push(...(JSON.parse(readFileSync(join(h, "projects", id, "project.json"), "utf8")).repos ?? [])); } catch {} }
  }
  return [...new Set(list.map((r) => resolve(tilde(String(r).trim()))))].filter((r) => existsSync(join(r, ".git")));
}

// ── git state ────────────────────────────────────────────────────────────────────────────────────
const git = (repo, args) => { try { return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 << 20 }); } catch { return ""; } };
/** head and, for each uncommitted file, the hash of what is in it now ("-" for a deleted one) */
export function snapshot(repos) {
  return repos.map((repo) => {
    const parts = git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).split("\0"), rels = [];
    for (let i = 0; i < parts.length && rels.length < 300; i++) {
      const e = parts[i]; if (!e) continue;
      const code = e.slice(0, 2), rel = e.slice(3);
      if (/^R|^C/.test(code)) i++;
      if (!NOISE.test(rel)) rels.push(rel);
    }
    const there = rels.filter((r) => existsSync(join(repo, r)));
    const hashes = there.length ? git(repo, ["hash-object", "--", ...there]).trim().split("\n") : [];
    const files = {};
    for (const r of rels) files[r] = hashes[there.indexOf(r)] || "-";
    return { repo, head: git(repo, ["rev-parse", "HEAD"]).trim(), files };
  });
}
/** what is different between two snapshots: files touched or committed, and the commits made in between */
export function changedSince(before = [], after = []) {
  const files = [], commits = [];
  for (const a of after) {
    const b = before.find((x) => x.repo === a.repo); if (!b) continue;
    const name = a.repo.split("/").pop(), set = new Set();
    const inCommits = a.head !== b.head && b.head ? git(a.repo, ["diff", "--name-only", b.head, a.head]).split("\n").filter(Boolean) : [];
    for (const rel of new Set([...Object.keys(a.files), ...Object.keys(b.files), ...inCommits])) {
      // uncommitted before: compare what is in it now (committed since without a further change is not a new change)
      const now = a.files[rel] ?? (b.files[rel] !== undefined ? (existsSync(join(a.repo, rel)) ? git(a.repo, ["hash-object", "--", rel]).trim() : "-") : undefined);
      if (b.files[rel] !== undefined && now === b.files[rel]) continue;
      if (!NOISE.test(rel)) set.add(rel);
    }
    for (const rel of [...set].sort()) files.push(`${name}/${rel}`);
    if (a.head !== b.head && b.head) commits.push(...git(a.repo, ["log", "--format=%h %s", `${b.head}..${a.head}`]).split("\n").filter(Boolean).map((c) => `${name} ${c.slice(0, 80)}`));
  }
  return { files, commits };
}

// ── progress ─────────────────────────────────────────────────────────────────────────────────────
/** The role's list now: {total, n (the current step; total + 1 when all ended), name, since, elapsedMs, steps} or null */
export function progress(h, task, now = Date.now()) {
  let list = null, marks = [];
  for (const x of readSteps(h, task)) {
    if (x.kind === "steps") { list = x; marks = []; } else marks.push(x);
  }
  if (!list) return null;
  const steps = list.steps.map((name, i) => {
    const start = marks.filter((m) => m.n === i + 1 && m.state === "start").pop(), end = marks.filter((m) => m.n === i + 1 && m.state === "done").pop();
    return { n: i + 1, name, start: start?.at, end: end?.at, snap: start?.snap, files: end?.files ?? [], commits: end?.commits ?? [], out: end?.out ?? "" };
  });
  const cur = steps.find((s) => !s.end), total = steps.length, since = cur?.start ? Date.parse(cur.start) : 0;
  return { total, n: cur ? cur.n : total + 1, name: cur?.name ?? "", since, elapsedMs: since ? Math.max(0, now - since) : 0, role: list.role ?? "", steps };
}
const secs = (ms) => (ms < 90_000 ? L(`${Math.round(ms / 1000)}초째`, `${Math.round(ms / 1000)}s in`) : L(`${Math.round(ms / 60_000)}분째`, `${Math.round(ms / 60_000)} min in`));
const stepOf = (n, total) => L(`${n}/${total}단계`, `step ${n}/${total}`);
/** "step 4/8 · 30 s in" (the board), with the record's usual length of one step when there is one */
export function progressLine(h, task, now = Date.now()) {
  const p = progress(h, task, now);
  if (!p) return "";
  if (p.n > p.total) return L(`${p.total}/${p.total}단계 끝`, `step ${p.total}/${p.total} done`);
  const est = stepEstimate(h, p.role, p.total);
  return `${stepOf(p.n, p.total)} · ${secs(p.elapsedMs)}${est ? ` · ${L("보통", "usually")} ${mins(est)}` : ""}`;
}
/** the role box's words for a steps command (cc/main.ts sees the call before it runs), or "" */
export function labelOf(command, h = aideHome()) {
  const c = String(command ?? "");
  const m = /steps\.mjs["']?\s+(set|done)\b/.exec(c);
  if (!m) return "";
  if (m[1] === "set") { const all = [...c.matchAll(/--step\s+(?:"([^"]*)"|'([^']*)'|(\S+))/g)].map((x) => x[1] ?? x[2] ?? x[3]); return all.length ? `${stepOf(1, all.length)} · ${all[0]}` : ""; }
  const task = /--task\s+["']?([\w-]+)/.exec(c)?.[1], n = Number(/--n\s+["']?(\d+)/.exec(c)?.[1]);
  const p = task && n ? progress(h, task) : null;
  if (!p) return "";
  return n >= p.total ? L(`${p.total}/${p.total}단계 끝`, `step ${p.total}/${p.total} done`) : `${stepOf(n + 1, p.total)} · ${p.steps[n].name}`;
}

/** Lines for a role continued after a restart (cc/main.ts resumeCut): finished steps and what each left, the step it was in,
 *  and what has changed since that step began. [] when the role declared no steps. */
export function stepBrief(h, task) {
  const p = progress(h, task);
  if (!p) return [];
  const some = (xs) => (xs.length > 8 ? `${xs.slice(0, 8).join(", ")} and ${xs.length - 8} more` : xs.join(", "));
  const out = [`Step log (${p.total} total, ${p.n - 1} done):`];
  for (const s of p.steps.filter((x) => x.end)) out.push(`  ${s.n}. Done · ${s.name}${s.out ? ` · ${s.out}` : ""}${s.files.length ? ` · changed files: ${some(s.files)}` : ""}${s.commits.length ? ` · commits: ${some(s.commits)}` : ""}`);
  const cur = p.steps[p.n - 1];
  if (cur) {
    const d = cur.snap ? changedSince(cur.snap, snapshot(cur.snap.map((x) => x.repo))) : { files: [], commits: [] };
    out.push(`  ${cur.n}. In progress · ${cur.name} · ${d.files.length || d.commits.length
      ? `Changed since this step started: ${some([...d.files, ...d.commits])}. It may be half done, so check with git diff first and don't do the same thing twice (someone else's work may have changed these: don't revert them)`
      : "No files changed since it started: do it again from the beginning"}`);
    for (const s of p.steps.slice(p.n)) out.push(`  ${s.n}. Remaining · ${s.name}`);
  }
  return out;
}

// ── writing ──────────────────────────────────────────────────────────────────────────────────────
export function setSteps(h, task, role, names, now) {
  write(h, { kind: "steps", task, role, steps: names }, now);
  write(h, { kind: "step", task, n: 1, state: "start", snap: snapshot(reposOf(h, role)) }, now);
}
export function doneStep(h, task, n, out = "", now = Date.now()) {
  const p = progress(h, task, now);
  if (!p) return "There is no step list. Write one with set first.";
  const s = p.steps[n - 1];
  if (!s) return `There is no step ${n} (${p.total} total).`;
  if (s.end) return `Step ${n} is already recorded as done. Current: ${p.n > p.total ? "all done" : `step ${p.n}`}.`;
  if (n !== p.n) return `You are now on step ${p.n} (${p.name}). Finish the steps in order, or if the plan has changed, rewrite the remaining steps with set.`;
  const repos = (s.snap ?? []).map((x) => x.repo), snap = snapshot(repos);
  const d = changedSince(s.snap ?? [], snap);
  write(h, { kind: "step", task, n, state: "done", role: p.role, ms: s.start ? now - Date.parse(s.start) : 0, files: d.files, commits: d.commits, ...(out ? { out } : {}) }, now);
  if (n < p.total) write(h, { kind: "step", task, n: n + 1, state: "start", snap }, now);
  return n < p.total ? `Step ${n}/${p.total} done. Now step ${n + 1}: ${p.steps[n].name}` : `All ${p.total} steps done.`;
}

// ── the gate ─────────────────────────────────────────────────────────────────────────────────────
/** outside the work: Aide's memory and work folders, and temporary files that are in no project repository */
function outside(h, agentType, f) {
  const abs = resolve(tilde(f)), under = (d) => abs === d || abs.startsWith(d + "/");
  return under(h) || (/^(\/private)?\/(tmp|var\/folders)\//.test(abs) && !reposOf(h, agentType).some(under));
}

/** Why a role's call waits for its steps, or null. Called by the stop guard (Bash) and the board hook (Edit, Write). */
export function gate(input, o = {}) {
  try {
    if (!input?.agent_id) return null;
    const tool = String(input.tool_name ?? ""), ti = input.tool_input ?? {};
    if (!/^(Bash|Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return null;
    if (!changing({ name: tool, input: ti })) return null;
    const h = o.home ?? aideHome();
    const file = String(ti.file_path ?? ti.notebook_path ?? "");
    if (file && outside(h, input.agent_type, file)) return null;
    if (!asksSteps(h, input.agent_type)) return null;
    const id = String(input.agent_id);
    if (progress(h, id)) return null;
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason:
      `Aide step log: before changing anything, break this task into ${MIN_STEPS}~${MAX_STEPS} steps and write them down (each step should be big enough to leave something behind when it's finished). Run Bash once: `
      + `node "${SCRIPT}" set --task ${id} --role ${input.agent_type} --step "first step" --step "second" --step "third". `
      + `Each time you finish a step: node "${SCRIPT}" done --task ${id} --n <number of the finished step> (you can put it in front of your next command with &&). After writing the steps, send the same call again.` } };
  } catch { return null; }
}

// ── command line ─────────────────────────────────────────────────────────────────────────────────
if (startedDirectly(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = { step: [] };
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("--")) continue;
    const k = rest[i].slice(2), v = rest[++i] ?? "";
    if (k === "step") a.step.push(v); else a[k] = v;
  }
  const h = aideHome();
  const fail = (m) => { console.error(m); process.exit(1); };
  if (!a.task) fail("Required: --task ID");
  if (cmd === "set") {
    if (a.step.length < MIN_STEPS || a.step.length > MAX_STEPS) fail(`There must be ${MIN_STEPS}~${MAX_STEPS} steps: give that many --step "…".`);
    setSteps(h, a.task, a.role ?? "", a.step);
    const est = stepEstimate(h, a.role ?? "", a.step.length);
    console.log(`Wrote ${a.step.length} steps. Now on step 1: ${a.step[0]}${est ? ` (from past records, one step usually takes ${mins(est)})` : ""}`);
  } else if (cmd === "done") {
    const m = doneStep(h, a.task, Number(a.n), a.out ?? "");
    console.log(m);
  } else if (cmd === "show") {
    console.log([progressLine(h, a.task), ...stepBrief(h, a.task)].filter(Boolean).join("\n") || "No steps have been written.");
  } else fail("set | done | show");
}
