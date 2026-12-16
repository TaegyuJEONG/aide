// 검증 강제 (2026-12-11, D89, the user said yes to the PM's plan): two gates in code, after D88 put them in words.
// 1) criteriaGate: a role's first change to a file in a project repository waits until the pass criteria the user OK'd are on
//    record. The record is in the role's instruction (or the main's continuation): a "[통과 기준] …" line, "[모드: 맡김]", or
//    "처리한 물음: <id>" whose question the user answered yes (tasks.jsonl reply, written by Aide's code). A small fix (D88: one
//    line of criteria, no waiting) is never stopped: `small` writes its criteria and opens one or two named files.
// 2) pushGate: a push (autopush.mjs --push, git push) waits until every commit not pushed yet has a QA pass on record. A pass
//    is written only by the QA role (a session that did not build it), through `qa`; commits that need no QA (words, prompts,
//    research: D89) carry "QA: 없음 (…)" from the commit tool (--no-qa). The user may push without QA: the main writes `waive`
//    after the user said so. autopush.mjs pushApproved checks the same, so no path around the hook pushes.
//   node verify.mjs small  --task ID --criteria "기준 한 줄" --files "a, b"
//   node verify.mjs qa     --by <QA의 agent id> --task <코더 일 id> --verdict pass|fail --repo <저장소> --commit <sha> [--commit …] --check "기준: 증거" [--check …]
//   node verify.mjs waive  --repo <저장소> --why "사용자 말 요약"           (메인만, 사용자가 QA 없이 올리라고 한 뒤)
//   node verify.mjs need   --repo <저장소>                                  (QA 통과가 없는 안 올린 commit)
//   node verify.mjs --hook                                                   (PreToolUse: stdin hook input)
// Records: AIDE_HOME/work/board/notes.jsonl (kind "criteria"), AIDE_HOME/work/board/qa.jsonl (QA verdicts and waivers).
// Any error in a hook: no decision (work is never stopped by a bug here).
import { startedDirectly } from "./is-main.mjs";
import { qaStepOn } from "./qa-step.mjs";
import { isYesFileEdit } from "./sendgate.mjs";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRANCH_SINCE, branchTrees, ensureTree, mainRoot, treeOf } from "./branches.mjs";
import { changing } from "./changing.mjs";
import { aideHome, asksSteps } from "./steps.mjs";

export const SCRIPT = fileURLToPath(import.meta.url);
const QA_ROLE = /(^|:)qa$/i;
/** a commit that needs no QA (words, prompts, research): the commit tool's --no-qa line */
export const NO_QA = /^QA: 없음(?=\s|$)/m;
const NOISE = /(^|\/)\.DS_Store$|\.log$|^data\/|(^|\/)__pycache__\/|\.pyc$/;
const tilde = (p) => String(p ?? "").replace(/^~(?=\/|$)/, homedir());
const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
const lines = (f) => { try { return readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }); } catch { return []; } };
const append = (f, o) => { mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n"); };
const notesFile = (h) => join(h, "work", "board", "notes.jsonl");
export const qaFile = (h) => join(h, "work", "board", "qa.jsonl");
const git = (repo, args) => { try { return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 << 20 }).trim(); } catch { return null; } };
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const under = (p, d) => p === d || p.startsWith(d + "/");

// ── 1. the criteria the user OK'd ──────────────────────────────────────────────────────────────
/** the project repositories (AIDE_HOME/projects/<id>/project.json repos) */
function projectRepos(h) {
  const out = [];
  let ids = []; try { ids = readdirSync(join(h, "projects")); } catch {}
  for (const id of ids) { try { out.push(...(JSON.parse(readFileSync(join(h, "projects", id, "project.json"), "utf8")).repos ?? []).map((r) => real(tilde(r)))); } catch {} }
  return [...new Set(out)];
}

/** The role's transcript: the hook's own field, else next to the main's transcript, else the task record. */
export function transcriptOf(input, h) {
  const own = String(input?.agent_transcript_path ?? "");
  if (own && existsSync(own)) return own;
  const id = String(input?.agent_id ?? ""), main = String(input?.transcript_path ?? "");
  const near = main ? join(main.replace(/\.jsonl$/, ""), "subagents", `agent-${id}.jsonl`) : "";
  if (near && existsSync(near)) return near;
  const t = lines(join(h, "tasks.jsonl")).filter((x) => x.id === id && x.session_file).pop();
  return t?.session_file ?? "";
}

/** What the main told the role: the instruction (first user turn) and its continuations. Not hook feedback, not tool results. */
export function instructions(path) {
  const out = [];
  for (const j of lines(path)) {
    if (j.type !== "user") continue;
    const c = j.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) && !c.some((x) => x?.type === "tool_result") ? c.filter((x) => x?.type === "text").map((x) => x.text).join("\n") : "";
    if (!text) continue;
    const cont = /^The coordinator sent a message[^:\n]*:\s*/;
    if (!out.length || cont.test(text)) out.push(text.replace(cont, ""));
  }
  return out;
}

const NO = /^\s*(아니|아뇨|나중|안\s?돼|하지\s?마|싫|그만|no\b)/i;
/** Where the user's OK of this work is on record in the instructions, or "". tasks: tasks.jsonl lines (id, reply). */
export function okFrom(texts, tasks = []) {
  for (const t of texts) {
    // the recent talk the code puts at the end of an instruction is not the main's words
    const own = String(t).split("\n[최근 대화 원문")[0];
    if (/^\s*\[통과 기준[^\]\n]*\]\s*\S/m.test(own)) return "criteria";
    if (/^\s*\[모드:\s*맡김\]/m.test(own)) return "trust";
    for (const m of own.matchAll(/^\s*(?:§\s*)?처리한 물음\s*[::]\s*(.+)$/gm)) {
      for (const id of m[1].match(/\ba[0-9a-f]{16}\b/g) ?? []) {
        const r = [...tasks].reverse().find((x) => x.id === id && x.reply?.answer)?.reply;
        if (r && !NO.test(String(r.answer))) return `answer:${id}`;
      }
    }
  }
  return "";
}

/** the files a call changes: the Edit/Write file, or what a shell command writes (workboard.mjs writeTargets) */
async function targetsOf(input) {
  const ti = input.tool_input ?? {}, cwd = String(input.cwd ?? process.cwd());
  const one = ti.file_path ?? ti.notebook_path;
  if (one) return [resolve(cwd, tilde(one))];
  const { writeTargets } = await import("./workboard.mjs");
  return writeTargets(String(ti.command ?? "")).map((f) => resolve(cwd, tilde(f)));
}

/** Why a role's change waits for the user's OK of the criteria, or null. */
export async function criteriaGate(input, o = {}) {
  try {
    if (!input?.agent_id) return null; // the main is not a builder
    const tool = String(input.tool_name ?? ""), ti = input.tool_input ?? {};
    if (!/^(Bash|Edit|Write|MultiEdit|NotebookEdit)$/.test(tool) || !changing({ name: tool, input: ti })) return null;
    if (QA_ROLE.test(String(input.agent_type ?? ""))) return null;
    const h = o.home ?? aideHome();
    if (!(o.isRole ?? asksSteps)(h, input.agent_type)) return null; // not an Aide role (think, Explore)
    const repos = (o.repos ?? projectRepos(h)).map(real);
    const files = (await targetsOf(input)).map(real).filter((f) => {
      // a branch folder (D96) is a repository of its own: its files are not the main checkout's ignored .worktrees
      const r = (repos.some((d) => under(f, d)) && treeOf(f)) || repos.find((d) => under(f, d));
      if (!r || f === r) return false;
      const rel = f.slice(r.length + 1);
      return !NOISE.test(rel) && git(r, ["check-ignore", "-q", rel]) === null;
    });
    if (!files.length) return null;
    const me = String(input.agent_id), notes = lines(notesFile(h)).filter((n) => n.kind === "criteria" && n.task === me);
    const then = () => branchGate(input, files, { ...o, home: h });
    if (notes.some((n) => n.how !== "small")) return then();
    const how = okFrom(instructions(o.transcript ?? transcriptOf(input, h)), lines(join(h, "tasks.jsonl")));
    if (how) { append(notesFile(h), { kind: "criteria", task: me, how }); return then(); }
    const small = notes.filter((n) => n.how === "small").pop();
    if (small) {
      const out = files.filter((f) => !small.files.includes(f));
      if (!out.length) return then();
      return deny(`에이드 통과 기준: 작은 수정으로 적은 파일(${small.files.map((f) => basename(f)).join(", ")}) 밖이야 (${out.map((f) => basename(f)).join(", ")}). `
        + `작은 수정이 아니었으면 파일을 더 바꾸지 말고, 통과 기준 한두 개를 제안하고 "이 기준으로 만들까요?"로 끝내 ("§맥락", "§답 이대로 만들기 | 아니요").`);
    }
    return deny(`에이드 통과 기준: 사용자가 OK한 통과 기준이 지시에 없어 (없는 것: "[통과 기준] …" 줄, [모드: 맡김], 사용자가 답한 "처리한 물음"). `
      + `작은 수정(고칠 것이 이미 정해진 한두 파일의 문구, 값, 버그 하나)이면 기다리지 말고 Bash 한 번: node "${SCRIPT}" small --task ${me} --criteria "기준 한 줄" --files "고칠 파일의 전체 경로, 쉼표로 (둘까지)". 그 뒤 같은 호출을 다시 보내. `
      + `그보다 큰 일이면 파일을 바꾸지 말고 통과 기준 한두 개를 제안하고 "이 기준으로 만들까요?"로 끝내 ("§맥락", "§답 이대로 만들기 | 아니요"): 사용자가 좋다고 하면 메인이 기준을 적어 이어 불러.`);
  } catch { return null; }
}

/** D96: a Coder's first change in the main checkout of a repository with QA (the folder the running Aide runs from) goes to the
 *  job's own branch folder instead: code makes it from main (branches.mjs ensureTree) and says where the same file is there.
 *  Only jobs handed over from BRANCH_SINCE on; AIDE_BRANCHES=0 turns it off. Any error: no decision. */
export function branchGate(input, files, o = {}) {
  try {
    if (!/(^|:)coder$/i.test(String(input?.agent_type ?? "")) || (o.env ?? process.env).AIDE_BRANCHES === "0") return null;
    const h = o.home ?? aideHome(), me = String(input.agent_id ?? "");
    const task = lines(join(h, "tasks.jsonl")).filter((t) => t.id === me).shift();
    if (!o.task && !(Date.parse(task?.at ?? "") >= (o.since ?? BRANCH_SINCE))) return null;
    const repos = (o.branchRepos ?? [...qaRepos(h)]).map(real);
    for (const f of files) {
      if (treeOf(f)) continue;
      const r = repos.find((d) => under(f, d));
      if (!r || mainRoot(r) !== r) continue;
      const made = ensureTree(r, me, o.task?.goal ?? task?.goal ?? "");
      if (made.why) return null;
      const rel = f.slice(r.length + 1);
      return deny(`에이드 가지 (D96): 이 일은 가지 ${made.branch}의 폴더 ${made.tree}에서 해 (main에서 ${made.made ? "방금 만들었어" : "만들어 둔 것"}). `
        + `${r}는 돌고 있는 에이드가 쓰는 main이라 고치지 않아. 같은 파일은 ${join(made.tree, rel)}. 시험·검사도 그 폴더에서 돌리고, 커밋은 그 폴더에서 commit-mine.mjs로 해. `
        + `끝 보고 §에 'QA 확인 남음: commit <sha …> (폴더 ${made.tree})'를 적어. main에 넣고 올리는 것은 QA 통과와 사용자의 좋다 뒤에 메인이 한다.`);
    }
    return null;
  } catch { return null; }
}

export function setSmall(h, task, criteria, files) {
  const fs = String(files ?? "").split(/,\s*/).map((f) => f.trim()).filter(Boolean).map((f) => real(tilde(f)));
  if (!task || !String(criteria ?? "").trim()) return "필요한 것: --task ID --criteria \"기준 한 줄\" --files \"경로\"";
  if (!fs.length || fs.length > 2) return "작은 수정은 파일 하나나 둘이야. 그보다 크면 기준을 제안하고 물어.";
  append(notesFile(h), { kind: "criteria", task, how: "small", criteria: String(criteria).trim(), files: fs });
  return `작은 수정으로 적었어: ${String(criteria).trim()} (열린 파일: ${fs.map((f) => basename(f)).join(", ")}). 첫 말에 이 기준을 한 줄로 적어.`;
}

// ── 2. QA verdicts and the push ─────────────────────────────────────────────────────────────────
/** the commits of `revs` (git rev-list arguments) */
const commitsOf = (repo, revs) => (git(repo, ["rev-list", ...revs]) ?? "").split("\n").filter(Boolean);
/** what a push from `repo` sends: everything `ref` has that no branch of the remote has. A brand-new branch has no upstream
 *  (@{u} fails): it is checked whole against the remote, not let through (D96). */
export const unpushed = (ref = "HEAD") => [...(ref === "--branches" ? ["--branches"] : [ref]), "--not", "--remotes"];
/** a commit's change as git patch-id (stable): the same after a rebase or a cherry-pick when the change is the same, else "" */
export function patchId(repo, sha) {
  try {
    const diff = execFileSync("git", ["-C", repo, "show", "--no-color", "--format=", "--no-ext-diff", sha], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });
    if (!diff.trim()) return "";
    return execFileSync("git", ["-C", repo, "patch-id", "--stable"], { input: diff, encoding: "utf8", timeout: 8000, stdio: ["pipe", "pipe", "ignore"] }).trim().split(/\s+/)[0] ?? "";
  } catch { return ""; }
}
/** the main checkout a record or a folder belongs to (a branch folder's records are its repository's) */
const keyOf = (p) => { const r = real(tilde(p)); return mainRoot(r) ?? r; };

const fullSha = (repo, s) => (/^[0-9a-f]{4,40}$/i.test(String(s)) ? git(repo, ["rev-parse", "--verify", "--quiet", `${s}^{commit}`]) : null);

/** Writes a QA verdict. Returns what the QA says next (or why it was not written). */
export function writeVerdict(h, a) {
  const at = a.repo ? git(real(tilde(a.repo)), ["rev-parse", "--show-toplevel"]) : null, repo = at ? keyOf(at) : null;
  if (!a.by || !a.task || !/^(pass|fail)$/.test(a.verdict ?? "") || !repo) return "필요한 것: --by <네 agent id> --task <코더 일 id> --verdict pass|fail --repo <저장소> --commit <sha> --check \"기준: 증거\"";
  const commits = (a.commit ?? []).map((c) => fullSha(repo, c));
  if (!commits.length || commits.some((c) => !c)) return "확인한 commit을 --commit으로 하나씩 적어 (이 저장소에 있는 것).";
  const checks = (a.check ?? []).map((c) => String(c).trim()).filter(Boolean);
  if (!checks.length) return "기준마다 --check \"기준: 무엇을 돌려 봤고 무엇이 나왔는지\"를 적어.";
  // the change of each commit too: a pass still counts after the branch catches up with main by a rebase (D96)
  append(qaFile(h), { kind: "verdict", by: a.by, task: a.task, verdict: a.verdict, repo: real(repo), commits, patches: commits.map((c) => patchId(repo, c)), checks });
  if (a.verdict === "pass") return `통과를 적었어 (commit ${commits.length}개). 끝 보고에서 push할지 물어.`;
  const fails = lines(qaFile(h)).filter((x) => x.kind === "verdict" && x.task === a.task && x.verdict === "fail").length;
  return fails >= 2
    ? `실패 ${fails}번째야. 더 돌려보내지 말고 끝 보고 첫 문장을 "확인 필요:"로 시작해 무엇이 왜 안 되는지와 증거를 적어 (사용자가 정해).`
    : "실패 1번째야. 끝 보고에 실패한 기준과 증거를 적어: 메인이 코더에게 한 번 돌려보내.";
}

/** The main's note that the user said to push without QA: covers the commits not pushed yet now. */
export function waive(h, repoArg, why) {
  const at = repoArg ? git(real(tilde(repoArg)), ["rev-parse", "--show-toplevel"]) : null;
  if (!at || !String(why ?? "").trim()) return "필요한 것: --repo <저장소> --why \"사용자가 한 말 요약\"";
  const commits = commitsOf(at, unpushed("HEAD"));
  append(qaFile(h), { kind: "waive", repo: keyOf(at), commits, why: String(why).trim() });
  return `QA 없이 올려도 되는 것으로 적었어 (commit ${commits.length}개).`;
}

/** Commits not pushed yet that need QA and have no pass on record (the last verdict on a commit counts). [{sha, subject}]
 *  root: any folder of the repository (a branch folder too). Which commits: what a push of o.ref (default HEAD) sends, i.e.
 *  everything no branch of the remote has (D96: before, a branch with no upstream gave an empty list), or o.range (rev-list
 *  arguments, e.g. ["main..feat/x"]). A commit without a record of its own keeps the verdict of the same change (patch-id):
 *  a rebase or a cherry-pick does not lose a QA pass, and a change that came out different needs QA again. */
export function qaMissing(root, o = {}) {
  if (!qaStepOn(o.settings)) return []; // the installed product: no QA step, so no commit waits for one
  const h = o.home ?? aideHome(), at = real(root), key = keyOf(at);
  const log = git(at, ["log", "--format=%H%x1f%s%x1f%B%x1e", ...(o.range ?? unpushed(o.ref ?? "HEAD"))]);
  if (log === null) return [];
  const qaTasks = new Set(lines(join(h, "tasks.jsonl")).filter((t) => /^qa$/i.test(String(t.role ?? ""))).map((t) => t.id));
  const state = new Map(), order = []; // order: [sha, verdict, patch?] in record order, for the patch-id match
  const set = (c, v, p) => { state.set(c, v); order.push([c, v, p]); };
  for (const r of lines(qaFile(h))) {
    if (!r.repo || (real(String(r.repo)) !== key && keyOf(String(r.repo)) !== key)) continue;
    // a verdict counts only from a QA role Aide handed work to (tasks.jsonl is written by Aide's code)
    if (r.kind === "verdict" && (o.anyQa || qaTasks.has(r.by))) (r.commits ?? []).forEach((c, i) => set(c, r.verdict, r.patches?.[i]));
    if (r.kind === "waive") for (const c of r.commits ?? []) set(c, "pass");
    if (r.kind === "small") for (const c of r.commits ?? []) set(c, "pass"); // a small fix's commit (smallCommits), written by Aide's code
  }
  let byPatch = null; // patch-id → the last verdict, made only when a commit has no record of its own
  const viaPatch = (sha) => {
    if (!order.length) return undefined;
    if (!byPatch) { byPatch = new Map(); for (const [c, v, p] of order) { const id = p || patchId(at, c); if (id) byPatch.set(id, v); } }
    const id = patchId(at, sha);
    return id ? byPatch.get(id) : undefined;
  };
  return log.split("\x1e").map((x) => x.trim()).filter(Boolean).map((x) => { const [sha, subject, body] = x.split("\x1f"); return { sha, subject, body }; })
    .filter((c) => !NO_QA.test(c.body ?? "") && (state.has(c.sha) ? state.get(c.sha) : viaPatch(c.sha)) !== "pass").map(({ sha, subject }) => ({ sha, subject }));
}

// ── 3. QA starts by itself (2026-12-11): when a coder's end report says "QA 확인 남음", code hands the work to QA ──────────
/** the short or full shas a coder's report names after "QA 확인 남음", or [] */
export function waitingShas(report) {
  const m = /QA 확인 남음\s*[::]?\s*([^\n]*)/.exec(String(report ?? ""));
  return m ? [...new Set(m[1].match(/\b[0-9a-f]{7,40}\b/gi) ?? [])] : [];
}

/** the repositories of projects that have a QA role */
function qaRepos(h) {
  const out = [];
  let ids = []; try { ids = readdirSync(join(h, "projects")); } catch {}
  for (const id of ids) { try { const p = JSON.parse(readFileSync(join(h, "projects", id, "project.json"), "utf8")); if ((p.roles ?? []).some((r) => /^qa$/i.test(r))) out.push(...(p.repos ?? []).map((r) => real(tilde(r)))); } catch {} }
  return new Set(out);
}

/** A small fix (the coder wrote `small`: the route the code records): its commits that touch only the files it opened need no QA.
 *  Marked once by Aide's code at the role's end (a record kind "small", counted by qaMissing). Returns the commits marked. */
export function smallCommits(h, task) {
  const small = lines(notesFile(h)).filter((n) => n.kind === "criteria" && n.task === task && n.how === "small").pop();
  if (!small || !task) return [];
  const done = new Set(lines(qaFile(h)).filter((r) => r.kind === "small").flatMap((r) => r.commits ?? []));
  const out = [];
  for (const root of projectRepos(h)) {
    const raw = git(root, ["log", "--format=%x1e%H", "--name-only", ...unpushed("--branches")]); // branch commits too (D96)
    if (!raw) continue;
    const mine = [];
    for (const part of raw.split("\x1e").map((x) => x.trim()).filter(Boolean)) {
      const [sha, ...fs] = part.split("\n").filter(Boolean);
      if (done.has(sha) || !fs.length) continue;
      // a small fix in a branch folder names the files there (D96)
      const named = (f) => small.files.some((s) => s === join(root, f) || s === real(join(root, f)) || (treeOf(s) && s.slice(treeOf(s).length + 1) === f));
      if (fs.every(named)) mine.push(sha);
    }
    if (mine.length) { append(qaFile(h), { kind: "small", task, repo: root, commits: mine }); out.push(...mine); }
  }
  return out;
}

/** What to hand to QA for a coder's end report, or why not. {go: [{repo, sha, subject}], why?} */
export function qaHandoff(report, o = {}) {
  const h = o.home ?? aideHome(), task = String(o.task ?? "");
  const asked = waitingShas(report);
  if (!asked.length) return { go: [] };
  if (QA_ROLE.test(String(o.role ?? ""))) return { go: [], why: "qa-itself" };
  const fails = lines(qaFile(h)).filter((x) => x.kind === "verdict" && x.task === task && x.verdict === "fail").length;
  if (fails >= 2) return { go: [], why: "failed-twice" }; // one re-check after the first fail, then the user decides
  const withQa = qaRepos(h), repos = projectRepos(h), go = [];
  let known = 0;
  for (const sha of asked) {
    for (const repo of repos) {
      const full = fullSha(repo, sha);
      if (!full) continue;
      if (!withQa.has(repo)) break;
      known++;
      // a commit QA has passed, or that needs none (small fix, "QA: 없음"), is not sent again
      const miss = qaMissing(repo, { home: h, anyQa: o.anyQa, ref: "--branches" }).find((c) => c.sha === full);
      // saved after the running Aide started and touching its code: QA may be looking at code that is not loaded yet
      const ct = Number(git(repo, ["show", "-s", "--format=%ct", full]) ?? 0) * 1000;
      const late = !!o.since && ct > o.since && (git(repo, ["show", "--name-only", "--format=", full]) ?? "").split("\n").some((f) => /^(src|helper|server|public)\//.test(f));
      // a commit on a branch (D96): QA tests it in that branch's folder, not in the main checkout
      const tree = branchTrees(repo).find((t) => t.branch && git(repo, ["merge-base", "--is-ancestor", full, t.branch]) !== null && git(repo, ["merge-base", "--is-ancestor", full, "main"]) === null)?.path ?? "";
      if (miss) go.push({ repo, sha: full, subject: miss.subject, late: late && !tree, tree });
      break;
    }
  }
  return go.length ? { go } : { go, why: known ? "already-checked" : "no-qa-project" };
}

/** the repository a push command pushes, or "" */
export function pushRepo(command, cwd) {
  const c = String(command ?? "");
  const ap = /(?:autopush\.mjs["']?\s+--push|branches\.mjs["']?\s+ship)\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(c);
  if (ap) return resolve(cwd, tilde(ap[1] ?? ap[2] ?? ap[3]));
  const gp = /(?:^|[;&|(\n]\s*)git\s+((?:-[Cc]\s+(?:"[^"]+"|'[^']+'|\S+)\s+)*)push\b/.exec(c);
  if (!gp) return "";
  const dir = /-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(gp[1]);
  const cd = /(?:^|[;&\n]\s*)cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&[^;\n]*git\s+(?:-[Cc]\s+\S+\s+)*push\b/.exec(c);
  return resolve(cwd, tilde(dir ? (dir[1] ?? dir[2] ?? dir[3]) : cd ? (cd[1] ?? cd[2] ?? cd[3]) : "."));
}

/** What a `git push` command sends, as refs to check (D96): its refspecs' sources (a deletion sends nothing), every branch for
 *  --all/--mirror, else the current branch ("HEAD"). An autopush or ship command: ["HEAD"] of the folder it names. */
export function pushRefs(command) {
  const c = String(command ?? "");
  const m = /(?:^|[;&|(\n]\s*)git\s+(?:-[Cc]\s+(?:"[^"]+"|'[^']+'|\S+)\s+)*push\b([^;&|\n]*)/.exec(c);
  if (!m) return ["HEAD"];
  const words = [...m[1].matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((w) => w[1] ?? w[2] ?? w[3]);
  if (words.some((w) => w === "--all" || w === "--mirror" || w === "--branches")) return ["--branches"];
  if (words.some((w) => w === "-d" || w === "--delete")) return [];
  const pos = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^(-o|--push-option|--repo|--receive-pack|--exec)$/.test(w)) { i++; continue; }
    if (!w.startsWith("-")) pos.push(w);
  }
  if (pos.length < 2) return ["HEAD"];
  return pos.slice(1).map((s) => s.replace(/^\+/, "").split(":")[0]).filter((s) => s && s !== "--tags").map((s) => (s === "@" ? "HEAD" : s));
}

/** PreToolUse on Bash (main and roles): the QA record is written only by its own role, and a push waits for QA. Or null. */
export function pushGate(input, o = {}) {
  try {
    if (String(input?.tool_name ?? "") !== "Bash") return null;
    const cmd = String(input.tool_input?.command ?? ""), who = String(input.agent_type ?? ""), me = String(input.agent_id ?? "");
    const h = o.home ?? aideHome();
    if (/verify\.mjs["']?\s+qa\b/.test(cmd)) {
      const by = /--by\s+["']?([\w-]+)/.exec(cmd)?.[1];
      if (!me || !QA_ROLE.test(who) || by !== me) return deny("에이드 QA: 판정은 QA 역할만, 자기 agent id로 적어 (--by). 만든 쪽은 자기 일을 통과시키지 않아.");
    }
    if (/verify\.mjs["']?\s+waive\b/.test(cmd) && me) return deny("에이드 QA: QA 없이 올리기는 사용자가 메인에게 직접 말한 뒤 메인만 적어. 끝 보고에 무엇이 QA를 못 거쳤는지 적어.");
    if (/qa\.jsonl/.test(cmd) && !/verify\.mjs/.test(cmd) && !/^\s*(cat|head|tail|wc|grep|jq)\b[^;&|>]*$/.test(cmd)) return deny("에이드 QA: QA 기록은 verify.mjs로만 적어.");
    const repo = pushRepo(cmd, String(input.cwd ?? process.cwd()));
    if (!repo) return null;
    const root = git(repo, ["rev-parse", "--show-toplevel"]);
    if (!root) return null;
    const miss = [...new Map(pushRefs(cmd).flatMap((ref) => qaMissing(root, { home: h, ref, settings: o.settings })).map((c) => [c.sha, c])).values()];
    if (!miss.length) return null;
    return deny(`에이드 QA: QA 통과 기록이 없는 commit ${miss.length}개라 push하지 않아 (${miss.slice(0, 4).map((c) => `${c.sha.slice(0, 7)} ${c.subject.slice(0, 40)}`).join(" / ")}${miss.length > 4 ? " …" : ""}). `
      + `기능·버그 수정이면 QA 역할이 OK 받은 기준을 직접 돌려 보고 통과를 적어야 해: ${me ? "끝 보고에 'QA 확인 남음'을 적어 (코드가 QA를 저절로 시작해)" : "그 프로젝트의 QA 역할에게 기준과 commit을 적어 맡겨"}. `
      + `사용자가 QA 없이 올리라고 직접 말했으면 메인이: node "${SCRIPT}" waive --repo "${root}" --why "사용자 말 요약". 다른 길로 올리지 마.`);
  } catch { return null; }
}

/** Edit / Write of the QA record: nobody writes it by hand */
export function recordEdit(input) {
  const f = String(input?.tool_input?.file_path ?? input?.tool_input?.notebook_path ?? "");
  if (isYesFileEdit(input)) return deny("Aide: only Aide's own code records the user's yes. Do not write or change that file.");
  return /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(String(input?.tool_name ?? "")) && /(^|\/)qa\.jsonl$/.test(f)
    ? deny("에이드 QA: QA 기록은 verify.mjs로만 적어.") : null;
}

// ── command line ─────────────────────────────────────────────────────────────────────────────────
if (startedDirectly(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "--hook") {
    let input = {};
    try { input = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch {}
    const d = recordEdit(input) ?? (await criteriaGate(input));
    if (d) process.stdout.write(JSON.stringify(d));
  } else {
    const a = { commit: [], check: [] };
    for (let i = 0; i < rest.length; i++) {
      if (!rest[i].startsWith("--")) continue;
      const k = rest[i].slice(2), v = rest[++i] ?? "";
      if (k === "commit" || k === "check") a[k].push(v); else a[k] = v;
    }
    const h = aideHome();
    if (cmd === "small") console.log(setSmall(h, a.task, a.criteria, a.files));
    else if (cmd === "qa") console.log(writeVerdict(h, a));
    else if (cmd === "waive") console.log(waive(h, a.repo, a.why));
    else if (cmd === "need") { const m = qaMissing(a.repo ?? ".", { home: h }); console.log(m.length ? m.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`).join("\n") : "QA가 남은 commit 없음"); }
    else { console.error("small | qa | waive | need | --hook"); process.exit(2); }
  }
}
