// Feature branches (D96, 2026-12-12, the user said yes to the PM's plan): each coder job builds on a branch of its own, in a
// folder of its own (a git worktree under <repo>/.worktrees/<name>), made from main. The main checkout, the folder the running
// Aide runs from, stays on main: half-finished work never changes the running Aide. QA checks the branch's commits there.
// Branches go into main one at a time (ship): if main moved, the branch catches up first (rebase); a commit whose change came
// out different needs QA again (verify.mjs qaMissing matches a rebased commit to its QA pass by git patch-id); then main moves
// forward to the branch (fast-forward only, no merge commits) and is pushed through autopush.mjs pushApproved (every gate).
//   node branches.mjs start --repo <repo> --task <task id> [--goal "task title"]   the job's folder and branch (made once)
//   node branches.mjs list  --repo <repo>                                    branch folders, and what each waits for
//   node branches.mjs merge <branch folder>                                  into main, no push
//   node branches.mjs ship  <branch folder>                                  into main, then push (only after the user's yes)
// One merge at a time per repository (a lock in the repository's git folder). Never forced, never a merge commit.
import { startedDirectly } from "./is-main.mjs";
import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPT = fileURLToPath(import.meta.url);
export const TREES = ".worktrees";
/** coder jobs handed over from this moment on build on a branch (the jobs already running when this came in stay on main) */
export const BRANCH_SINCE = Date.parse("2026-12-12T08:40:00Z");

const run = (cwd, args, timeout = 60_000) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout, maxBuffer: 64 << 20 });
const out = (cwd, ...args) => { const r = run(cwd, args); return r.status === 0 ? r.stdout.trim() : null; };
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const rootCache = new Map();
/** The main checkout of a repository, from any of its folders (a branch folder included). null when not a repository. */
export function mainRoot(p) {
  const key = String(p ?? "");
  if (rootCache.has(key)) return rootCache.get(key);
  const common = out(key, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const r = common ? real(basename(common) === ".git" ? dirname(common) : common) : null;
  rootCache.set(key, r);
  return r;
}

/** The branch folder a path is in (<repo>/.worktrees/<name>), or null */
export function treeOf(abs) {
  const m = /^(.*?)\/\.worktrees\/([^/]+)(?:\/|$)/.exec(String(abs ?? ""));
  return m && existsSync(join(m[1], TREES, m[2], ".git")) ? join(m[1], TREES, m[2]) : null;
}

/** The repository's folders: [{path, branch, head}] (branch without refs/heads/, "" when detached) */
export function trees(root) {
  const raw = out(root, "worktree", "list", "--porcelain");
  if (!raw) return [];
  return raw.split("\n\n").map((b) => {
    const get = (k) => (b.split("\n").find((l) => l.startsWith(k + " ")) ?? "").slice(k.length + 1);
    return { path: real(get("worktree")), branch: get("branch").replace(/^refs\/heads\//, ""), head: get("HEAD") };
  }).filter((t) => t.path);
}
/** the branch folders (under .worktrees) only */
export const branchTrees = (root) => trees(root).filter((t) => t.path.startsWith(join(real(root), TREES) + "/"));

export const slugify = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36).replace(/-+$/, "");
const tail = (task) => String(task ?? "").replace(/[^0-9a-z]/gi, "").slice(-6).toLowerCase();
export const branchName = (task, goal = "") => `feat/${slugify(goal) || "job"}-${tail(task)}`;

/** the branch folders and node_modules link stay out of the main checkout's git status (local, never committed) */
function exclude(root) {
  const common = out(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!common) return;
  const f = join(common, "info", "exclude");
  let t = ""; try { t = readFileSync(f, "utf8"); } catch {}
  const want = [`/${TREES}/`, "/node_modules"].filter((l) => !t.split("\n").includes(l));
  if (!want.length) return;
  mkdirSync(dirname(f), { recursive: true });
  appendFileSync(f, `${t && !t.endsWith("\n") ? "\n" : ""}# Aide branch folders (D96)\n${want.join("\n")}\n`);
}

/** The folder and branch of a job in a repository, made from main the first time. {tree, branch, made} or {why} */
export function ensureTree(repo, task, goal = "", o = {}) {
  const root = mainRoot(repo);
  if (!root || !task) return { why: "A repository and a job id are required" };
  const mine = branchTrees(root).find((t) => t.branch.startsWith("feat/") && t.branch.endsWith(`-${tail(task)}`));
  if (mine) return { tree: mine.path, branch: mine.branch, made: false };
  const base = o.base ?? "main";
  if (out(root, "rev-parse", "--verify", "--quiet", `refs/heads/${base}`) === null) return { why: `There is no ${base} branch` };
  const branch = branchName(task, goal), dir = join(root, TREES, branch.slice("feat/".length));
  exclude(root);
  const r = run(root, ["worktree", "add", "--quiet", "-b", branch, dir, base], 120_000);
  if (r.status !== 0) return { why: `Could not create the branch folder: ${(r.stderr ?? "").trim().split("\n").pop()?.slice(0, 160)}` };
  // the same packages as main: a link, never a copy (a type check or a test runs in the branch folder as it does in main)
  if (existsSync(join(root, "node_modules")) && !existsSync(join(dir, "node_modules"))) { try { symlinkSync(join(root, "node_modules"), join(dir, "node_modules")); } catch {} }
  return { tree: real(dir), branch, made: true };
}

/** files changed between two commits that the running Aide loads (it needs a restart to use them) */
export const runningCode = (root, from, to) => (from && to && from !== to ? (out(root, "diff", "--name-only", from, to) ?? "") : "").split("\n").filter((f) => /^(src|helper|server|public|tts|config)\//.test(f));

/** One merge into main at a time per repository: a lock file in its git folder. Waits up to `waitMs`; a dead holder's lock goes. */
function locked(root, fn, waitMs = 300_000) {
  const common = out(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const f = join(common, "aide-ship.lock"), t0 = Date.now();
  for (;;) {
    try { const fd = openSync(f, "wx"); writeSync(fd, String(process.pid)); closeSync(fd); break; } catch {}
    const pid = Number((() => { try { return readFileSync(f, "utf8"); } catch { return ""; } })());
    let alive = false; try { if (pid) { process.kill(pid, 0); alive = true; } } catch {}
    if (!alive) { try { unlinkSync(f); } catch {} continue; }
    if (Date.now() - t0 > waitMs) return { status: "stopped", why: "Another branch is being merged into main. Try again in a moment" };
    sleep(500);
  }
  try { return fn(); } finally { try { unlinkSync(f); } catch {} }
}

/**
 * A branch into main (and with push: main pushed). folder: the branch folder (or any folder of the repository, with o.branch).
 * status: merged (pushed: pushApproved's answer when asked), qa (commits that need a QA pass first, with the folder to test in),
 * conflict (main and the branch changed the same lines: nothing changed), stopped (why).
 * o: branch, push (default false), pushFn (pushApproved), qa (qaMissing), keep (leave the folder), waitMs.
 */
export async function merge(folder, o = {}) {
  const root = mainRoot(folder);
  if (!root) return { status: "stopped", why: "Not a git repository" };
  const branch = o.branch ?? out(folder, "symbolic-ref", "--short", "HEAD");
  if (!branch || branch === "main") return { status: "stopped", why: "Run this in the folder of a branch other than main" };
  const { qaMissing } = await import("./verify.mjs");
  const qa = o.qa ?? qaMissing;
  let pushFn = o.pushFn;
  if (o.push && !pushFn) pushFn = (await import("./autopush.mjs")).pushApproved;
  return locked(root, () => {
    const tree = trees(root).find((t) => t.branch === branch)?.path ?? null;
    if (out(root, "symbolic-ref", "--short", "HEAD") !== "main") return { status: "stopped", why: "The repository's main folder is not on main" };
    const before = out(root, "rev-parse", "main");
    // 1. catch up: main moved since the branch was made
    if (run(root, ["merge-base", "--is-ancestor", "main", branch]).status !== 0) {
      if (!tree) return { status: "stopped", why: `Could not catch up because ${branch} has no folder` };
      if (out(tree, "status", "--porcelain", "--untracked-files=no")) return { status: "stopped", why: "The branch folder has uncommitted changes" };
      const r = run(tree, ["rebase", "--quiet", "main"], 120_000);
      if (r.status !== 0) {
        const files = (out(tree, "diff", "--name-only", "--diff-filter=U") ?? "").split("\n").filter(Boolean);
        run(tree, ["rebase", "--abort"]);
        return { status: "conflict", files, tree, why: `The same lines were changed as on main: ${files.join(", ") || "unknown"}. In the branch folder, bring in main, fix it, then get QA again` };
      }
    }
    // 2. every commit of the branch has a QA pass (a rebased commit whose change is the same keeps its pass: patch-id)
    const miss = qa(root, { range: [`main..${branch}`], home: o.home });
    if (miss.length) return { status: "qa", tree, miss, why: `${miss.length} commit(s) without a QA pass: QA check still needed: commit ${miss.map((c) => c.sha.slice(0, 7)).join(", ")} (folder ${tree ?? root})` };
    // 3. main moves forward to the branch: fast-forward only
    const head = out(root, "rev-parse", branch);
    const ff = run(root, ["merge", "--ff-only", "--quiet", branch]);
    if (ff.status !== 0) return { status: "stopped", why: `Could not move main forward: ${(ff.stderr ?? "").trim().split("\n").pop()?.slice(0, 160)}` };
    const restart = runningCode(root, before, head);
    // 4. the folder and the branch go (the commits are on main now)
    if (!o.keep && tree) { run(root, ["worktree", "remove", "--force", tree]); run(root, ["branch", "-d", branch]); }
    const pushed = pushFn ? pushFn(root) : null;
    return { status: "merged", branch, head, restart, pushed };
  }, o.waitMs);
}

/** branch folders and what each waits for */
export async function list(repo, o = {}) {
  const root = mainRoot(repo);
  if (!root) return [];
  const { qaMissing } = await import("./verify.mjs");
  return branchTrees(root).map((t) => ({ ...t, ahead: Number(out(root, "rev-list", "--count", `main..${t.branch}`) ?? 0), behind: Number(out(root, "rev-list", "--count", `${t.branch}..main`) ?? 0), qa: t.branch ? qaMissing(root, { range: [`main..${t.branch}`], home: o.home }) : [] }));
}

/** what a merge's answer says to the main (one or two sentences) */
export function say(r) {
  if (r.status === "merged") {
    const p = r.pushed;
    const pushLine = !p ? "I didn't push." : p.status === "pushed" ? `I pushed main (commits: ${p.n}).` : p.status === "stopped" ? `Stopped pushing main: ${p.why}.` : "There was nothing to push.";
    return `Merged ${r.branch} into main (${r.head.slice(0, 7)}). ${pushLine}${r.restart.length ? ` The running Aide has to be restarted to use the new code (${r.restart.slice(0, 4).join(", ")}${r.restart.length > 4 ? " …" : ""}).` : ""}`;
  }
  return r.why ?? r.status;
}

// ── command line ─────────────────────────────────────────────────────────────────────────────────
if (startedDirectly(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = { _: [] };
  for (let i = 0; i < rest.length; i++) rest[i].startsWith("--") ? (a[rest[i].slice(2)] = rest[++i] ?? "") : a._.push(rest[i]);
  if (cmd === "start") {
    const r = ensureTree(a.repo ?? ".", a.task, a.goal ?? "");
    console.log(r.why ?? `${r.made ? "Created" : "Already exists"}: branch ${r.branch}, folder ${r.tree}`);
    if (r.why) process.exit(1);
  } else if (cmd === "list") {
    const l = await list(a.repo ?? ".");
    console.log(l.length ? l.map((t) => `${t.branch} · ${t.path} · ${t.ahead} ahead of main, ${t.behind} behind · QA remaining ${t.qa.length}`).join("\n") : "No branch folders");
  } else if (cmd === "merge" || cmd === "ship") {
    const r = await merge(a._[0] ?? ".", { push: cmd === "ship", branch: a.branch });
    console.log(say(r));
    console.log(JSON.stringify({ status: r.status, pushed: r.pushed?.status }));
    if (r.status !== "merged" || (cmd === "ship" && r.pushed?.status === "stopped")) process.exit(1);
  } else { console.error("start | list | merge | ship"); process.exit(2); }
}
