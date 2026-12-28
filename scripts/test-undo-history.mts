// A job that can be undone leaves the version history alone: what the gate turns down, what the worker is given, and, with
// real temporary repositories, that Undo puts the history back when that is safe and says so when it is not.
//   npx tsx scripts/test-undo-history.mts
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failed = 0, total = 0;
const ok = (name: string, cond: unknown, more: unknown = "") => { total++; console.log(`${cond ? "✓" : "✗"} ${name}${!cond && more !== "" ? ` (${JSON.stringify(more)})` : ""}`); if (!cond) failed++; };
const root = realpathSync(mkdtempSync(join(tmpdir(), "undo-history-")));
const HOME = join(root, "home"), AIDE = join(HOME, ".aide");
mkdirSync(AIDE, { recursive: true });
Object.assign(process.env, { HOME, AIDE_HOME: AIDE, GIT_CONFIG_NOSYSTEM: "1", VS_GH: "/usr/bin/false", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });

const { decideWorker } = await import("../src/project-gate.mjs" as string);
const U = await import("../src/first-job-undo.js");
const PW = await import("../src/project-work.js");
const UP = await import("../src/user-projects.js");

const git = (cwd: string, ...a: string[]) => String(spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).stdout).trim();
let n = 0;
function repo() {
  const cwd = join(HOME, "projects", `p${++n}`);
  mkdirSync(join(cwd, "node_modules"), { recursive: true });
  mkdirSync(join(cwd, "empty"), { recursive: true });
  writeFileSync(join(cwd, "a.txt"), "one\n");
  writeFileSync(join(cwd, ".gitignore"), "node_modules\n");
  git(cwd, "init", "-q", "-b", "main"); git(cwd, "add", "-A"); git(cwd, "commit", "-qm", "First");
  writeFileSync(join(cwd, "a.txt"), "one\nunsaved by the user\n");
  return cwd;
}

// ---- the gate
const at = repo();
const gate = (command: string, undo = true) => decideWorker({ tool_name: "Bash", tool_input: { command }, cwd: at }, { cwd: at, access: "change", home: AIDE, undo });
const refused = ["git commit -am x", "git stash", "git stash pop", "git reset --hard", "git checkout -- a.txt", "git switch -c other", "git restore a.txt", "git clean -fdx", "git rebase main", "git merge x", "git pull", "git push",
  "git branch -D main", "git branch new", "git tag v1", "git config user.name x", "git worktree add ../w", "git add -A", "git -C . commit -m x", "git --git-dir=.git --work-tree . commit -m x", "GIT_DIR=.git git commit -m x", "env X=1 /usr/bin/git commit",
  "sh -c 'git commit -am x'", 'bash -c "git stash"', "echo a.txt | xargs git checkout", "echo 'git commit' | sh", "ls && git stash", "x=$(git stash)", "git -c alias.st=stash st", "G=git; $G commit", "g\\it commit -m x",
  "rm -rf .git", "rm .git/index", "mv .git /tmp/x", "rm -rf node_modules", "rm -r ./target/", "rm -rf .", "rm -rf *", `rm -rf ${at}`, "find . -name '*.log' -delete", "cargo clean", "npm ci"];
for (const c of refused) ok(`turned down: ${c}`, gate(c));
for (const c of ["git status", "git diff --stat", "git log --oneline -5", "git show HEAD", "git -C . log", "git branch", "git branch --show-current", "git remote -v", "git stash list", "git config --get user.name", "git tag -l", "rm a.txt", "rm -rf dist build", "rm -rf dist/*", "npm run ci", "cat .gitignore", "npm test", "mv a.txt b.txt"]) ok(`allowed: ${c}`, gate(c) === null, gate(c));
ok("a job with no Undo keeps git (a later request that is then sent)", gate("git commit -am x", false) === null);
ok("a file in a folder Undo keeps no copy of is not written", decideWorker({ tool_name: "Write", tool_input: { file_path: join(at, "node_modules/x.js") }, cwd: at }, { cwd: at, access: "change", home: AIDE, undo: true }));

// ---- what the worker is given
const entry = UP.ensure(at)!;
const plan = PW.workerPlan(entry, UP.BUILDER, "x", { undo: true, fresh: true });
const set = JSON.parse(plan.args[plan.args.indexOf("--settings") + 1]);
ok("its commands cannot write the version history (sandbox)", set.sandbox.filesystem.denyWrite.includes(join(at, ".git")), set.sandbox.filesystem);
ok("its commands cannot read the home's private places (sandbox)", [".ssh", ".aws", ".gnupg", ".netrc", ".config/gh", "Library/Keychains", ".aide"].every((p) => set.sandbox.filesystem.denyRead.includes(join(HOME, p))), set.sandbox.filesystem.denyRead);
ok("... and can still read tools kept in the home folder", ![HOME, join(HOME, ".nvm"), join(HOME, ".pyenv"), join(HOME, ".npm"), join(HOME, "Library")].some((p) => set.sandbox.filesystem.denyRead.includes(p)));
ok("the worker is told", plan.args[plan.args.indexOf("--append-system-prompt") + 1].includes(PW.UNDO_RULE));
ok("a later request's worker is not", !JSON.parse(PW.workerPlan(entry, UP.BUILDER, "x", { fresh: true }).args.join("\u0000").split("\u0000--settings\u0000")[1].split("\u0000")[0]).sandbox.filesystem.denyWrite.includes(join(at, ".git")));

// ---- should git run anyway: Undo
function job(cwd: string, run: () => void) {
  const store = join(root, "copy", `${++n}`), snap = U.snapshot(cwd, store), from = Date.now();
  run();
  const spans: [number, number][] = [[from, Date.now()]];
  U.left(store, spans);
  return { store, snap, list: U.changes(snap, undefined, spans), moved: U.moved(snap) };
}
const state = (cwd: string) => [git(cwd, "rev-parse", "HEAD"), git(cwd, "for-each-ref"), git(cwd, "stash", "list"), git(cwd, "status", "--porcelain"), readFileSync(join(cwd, "a.txt"), "utf8"), existsSync(join(cwd, "empty"))].join("|");
for (const [name, run] of [
  ["a commit that took the user's unsaved work along", (c: string) => { writeFileSync(join(c, "a.txt"), "job\n"); git(c, "commit", "-qam", "job"); }],
  ["a stash", (c: string) => { git(c, "stash"); rmSync(join(c, "empty"), { recursive: true }); }],
  ["a new branch with a commit on it", (c: string) => { git(c, "checkout", "-qb", "job"); git(c, "commit", "-qam", "job"); git(c, "tag", "job-tag"); }],
] as const) {
  const cwd = repo(), was = state(cwd), j = job(cwd, () => run(cwd));
  const r = U.restore(j.store, j.list);
  ok(`${name}: seen, and undone exactly`, j.moved && r.history === "restored" && state(cwd) === was, [j.moved, r, was, state(cwd)]);
}
{
  const cwd = repo(), j = job(cwd, () => { writeFileSync(join(cwd, "a.txt"), "job\n"); git(cwd, "commit", "-qam", "job"); });
  git(cwd, "commit", "-qm", "the user's own, later", "--allow-empty");
  const head = git(cwd, "rev-parse", "HEAD"), r = U.restore(j.store, j.list);
  ok("the history moved on after the job: left as it is, and said", r.history === "left" && git(cwd, "rev-parse", "HEAD") === head, r);
}
{
  const cwd = repo(), head = git(cwd, "rev-parse", "HEAD"), j = job(cwd, () => writeFileSync(join(cwd, "a.txt"), "job\n"));
  const r = U.restore(j.store, j.list);
  ok("a job that left the history alone: nothing said about it", !j.moved && r.history === "" && git(cwd, "rev-parse", "HEAD") === head && readFileSync(join(cwd, "a.txt"), "utf8") === "one\nunsaved by the user\n", r);
}

rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${total} failed` : `\nall ${total} passed`);
process.exit(failed ? 1 : 0);
