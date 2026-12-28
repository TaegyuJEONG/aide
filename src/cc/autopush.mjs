// The push the user said yes to, for two private repos only (docs/spec/09 D88; the gates are D72's). Nothing pushes by
// itself: scripts/commit-mine.mjs only commits. Every gate must pass, else nothing is pushed. Never forced.
//   node src/cc/autopush.mjs --scan <repo>    look for key-like text in the commits not pushed yet (pushes nothing)
//   node src/cc/autopush.mjs --push <repo>    push every commit not pushed yet, only after the user said yes
import { startedDirectly } from "./is-main.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { qaMissing } from "./verify.mjs";
import { mainRoot } from "./branches.mjs";
import { L } from "../lang.mjs";

/** GitHub repos this script may push after the user's yes. Anything else the user pushes. */
export const ALLOWED = String(process.env.AIDE_AUTOPUSH_REPOS ?? "").split(",").filter(Boolean);

const SECRET_NAME = /^(\.env(\..*)?|credentials.*\.json|settings\.local\.json|\.answers\.json|apply-accounts\.json|id_(rsa|ed25519)|.*\.(pem|p12|key|keychain))$/i;
const SECRET_TEXT = [
  /sk-ant-[\w-]{10,}|\bsk-[A-Za-z0-9_-]{24,}|\bgh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,}|\bAIza[\w-]{30,}|\bxox[baprs]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}|\bAQED[\w-]{40,}|-----BEGIN [A-Z ]*PRIVATE KEY/,
  /(?:api[_-]?key|secret|token|password)[\w"']{0,6}\s*[:=]\s*["'][A-Za-z0-9_\-/+=]{24,}["']/i,
];

const run = (cwd, args, timeout = 60_000) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout, maxBuffer: 512 * 1024 * 1024 });
const out = (cwd, ...args) => { const r = run(cwd, args); return r.status === 0 ? r.stdout.trim() : null; };

export const slugOf = (url) => /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url ?? "")?.[1]?.toLowerCase() ?? null;

/** This repo's slug when it is one this script may push: on main, tracking origin/main, with exactly one push address. */
function target(root, allow) {
  const urls = (out(root, "remote", "get-url", "--push", "--all", "origin") ?? "").split("\n").filter(Boolean);
  const slug = urls.length === 1 ? slugOf(urls[0]) : null;
  if (!slug || !allow.includes(slug)) return null;
  if (out(root, "symbolic-ref", "--short", "HEAD") !== "main" || out(root, "rev-parse", "--abbrev-ref", "@{u}") !== "origin/main") return null;
  return slug;
}

const ahead = (root) => Number(out(root, "rev-list", "--count", "@{u}..HEAD") ?? NaN);

/** What the commit tool says last: nothing was pushed, how many commits wait, and how they go after a yes. */
export function pushHint(root, { allow = ALLOWED } = {}) {
  root = realpathSync(root);
  // a branch folder (D96): its commits go into main through the merge tool, after QA and the user's yes
  const main = mainRoot(root), branch = out(root, "symbolic-ref", "--short", "HEAD");
  if (main && main !== root && branch && branch !== "main") {
    const own = Number(out(root, "rev-list", "--count", "main..HEAD") ?? 0);
    const noQa = qaMissing(root, { range: ["main..HEAD"] });
    const ship = fileURLToPath(new URL("./branches.mjs", import.meta.url));
    return noQa.length
      ? `push는 안 했어. 가지 ${branch}에 main에 없는 commit ${own}개. 기능·버그 수정이면 끝 보고 §에 'QA 확인 남음: commit ${noQa.map((c) => c.sha.slice(0, 7)).join(", ")} (폴더 ${root})'을 적어 (코드가 QA를 저절로 시작해). 말·지시문 고치기나 조사였으면 커밋할 때 --no-qa "이유"를 붙였어야 해.`
      : `Not pushed. Branch ${branch} has ${own} commit(s) that are not in main, and QA is all done. If the user says yes, the main agent runs: node "${ship}" ship "${root}" (puts them into main one at a time and pushes)`;
  }
  const n = ahead(root), left = Number.isFinite(n) ? ` Unpushed commits: ${n}.` : "";
  if (!target(root, allow)) return `Not pushed.${left} The user pushes this repository themselves.`;
  const noQa = qaMissing(root); // D89: a feature or a bug fix is pushed after the QA role passed it
  return noQa.length
    ? `push는 안 했어.${left} QA 통과가 없는 commit ${noQa.length}개: 기능·버그 수정이면 push를 묻지 말고 끝 보고 §에 'QA 확인 남음: commit ${noQa.map((c) => c.sha.slice(0, 7)).join(", ")}'을 적어 (코드가 QA를 저절로 시작해). 말·지시문 고치기나 조사였으면 커밋할 때 --no-qa "이유"를 붙였어야 해.`
    : `Not pushed.${left} If the pass criteria are met, ask the user whether to push, and only after they say yes, run: node "${fileURLToPath(import.meta.url)}" --push "${root}"`;
}

/** Key-like text in the commits of `range` (added lines, messages, file names). Returns places, never the value. */
export function scanSecrets(root, range) {
  const r = run(root, ["log", "--diff-merges=first-parent", "-p", "-U0", "--no-color", "--text", "--no-textconv", "--no-ext-diff", "--no-renames", "--format=%x01%h%n%B", range], 300_000);
  if (r.status !== 0) throw new Error("Could not read the commit contents");
  const hits = new Map();
  for (const block of r.stdout.split("\x01").slice(1)) {
    const lines = block.split("\n"), commit = lines[0];
    let file = "(커밋 설명)", inDiff = false;
    const hit = (kind) => hits.set(`${commit}\t${file}\t${kind}`, { commit, file, kind });
    for (const l of lines.slice(1)) {
      if (l.startsWith("diff --git ")) {
        inDiff = true; file = l.slice(l.lastIndexOf(" b/") + 3);
        continue;
      }
      if (l.startsWith("new file mode") && SECRET_NAME.test(basename(file))) hit("secret file name");
      if (inDiff && (!l.startsWith("+") || l.startsWith("+++ "))) continue;
      if (SECRET_TEXT[0].test(l)) hit("key pattern");
      else if (SECRET_TEXT[1].test(l)) hit("line that looks like a secret value");
    }
  }
  return [...hits.values()];
}

// The user's words quoted next to who said them ("사용자: \"…\"" (User: "…"), "사용자가 정함. \"…\"" (Decided by the user. "…")): the repo's design notes
// and comments say what was decided, in their own wording. Prose only (.md, comment lines, commit messages).
const QUOTED = /(?:사용자(?:가 (?:정함|요청|승인|말[^"“\n]{0,6}))?\s*[:.(]\s*\(?|the user:\s*)["“](?=[^"”\n]*[가-힣])[^"”\n]{12,}/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#|<!--)|\s\/\/\s/;

/** One written line that quotes the user. `file` null is a commit message; in code only comment lines count.
 *  The push check below and the write-time hook (quoteguard.mjs) share it. */
export const quotedLine = (file, text) => QUOTED.test(text) && (file === null || file.endsWith(".md") || COMMENT.test(text));

/** Quoted words of the user in the lines `range` adds, intermediate commits included. Returns places, never the words. */
export function scanQuotes(root, range) {
  const r = run(root, ["log", "--diff-merges=first-parent", "-p", "-U0", "--no-color", "--no-textconv", "--no-ext-diff", "--no-renames", "--format=%x01%h%n%B", range], 300_000);
  if (r.status !== 0) throw new Error("Could not read the commit contents");
  const hits = new Map();
  for (const block of r.stdout.split("\x01").slice(1)) {
    const lines = block.split("\n"), commit = lines[0];
    let file = "(commit message)", inDiff = false;
    for (const l of lines.slice(1)) {
      if (l.startsWith("diff --git ")) { inDiff = true; file = l.slice(l.lastIndexOf(" b/") + 3); continue; }
      if (inDiff && (!l.startsWith("+") || l.startsWith("+++ "))) continue;
      const text = inDiff ? l.slice(1) : l;
      if (quotedLine(inDiff ? file : null, text)) hits.set(`${commit}\t${file}`, { commit, file });
    }
  }
  return [...hits.values()];
}

function ghVisibility(slug) {
  const gh = existsSync("/opt/homebrew/bin/gh") ? "/opt/homebrew/bin/gh" : "gh";
  const r = spawnSync(gh, ["repo", "view", slug, "--json", "visibility", "-q", ".visibility"], { encoding: "utf8", timeout: 20_000 });
  return r.status === 0 ? r.stdout.trim().toUpperCase() : null;
}

/** The checks run on exactly what would be pushed: `sha` unpacked alone, not the working folder with others' changes.
 *  Answer: "" or why not. `report` gets what actually ran, and `unrun` when the answer is not a failed check. */
export function defaultChecks(root, sha, slug, report = { ran: [] }) {
  const box = mkdtempSync(join(tmpdir(), "aide-push-")), tree = join(box, basename(root));
  const unrun = (why) => { report.unrun = true; return why; };
  if (run(root, ["worktree", "add", "--quiet", "--detach", tree, sha]).status !== 0) return unrun(L("검사할 사본을 만들지 못했어", "Could not make a copy to check"));
  try {
    const step = (label, cmd, args, env = {}) => {
      report.ran.push(label);
      const r = spawnSync(cmd, args, { cwd: tree, encoding: "utf8", timeout: 240_000, env: { ...process.env, ...env } });
      if (r.status === 0) return "";
      const last = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n")[0]?.slice(0, 160) ?? "";
      return L(`${label} 실패: ${last || "끝나지 않았어"}`, `${label} failed: ${last || "did not finish"}`);
    };
    if (slug.endsWith("/aide")) {
      if (existsSync(join(root, "node_modules"))) symlinkSync(join(root, "node_modules"), join(tree, "node_modules"));
      return step(L("타입 검사", "Type check"), join(tree, "node_modules/.bin/tsc"), ["--noEmit"])
        || step(L("스펙 일치 검사", "Spec check"), join(tree, "node_modules/.bin/tsx"), ["scripts/spec.mts", "--check"], { SPEC_CC: resolve(root, "command-center") });
    }
    return unrun(L("이 저장소의 검사가 정해져 있지 않아", "No checks are set for this repository"));
  } finally {
    run(root, ["worktree", "remove", "--force", tree]);
    rmSync(box, { recursive: true, force: true });
  }
}

const aideHome = () => process.env.AIDE_HOME || join(homedir(), ".aide");

/** One line per check run, and one before it while it runs. Keyed by the commits it covers: the code does not know the
 *  task id here, and the command center's card finds its run through its own commits (cc/cardsteps.py). Never throws. */
function record(entry) {
  try {
    const dir = join(aideHome(), "work", "board");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "checks.jsonl"), JSON.stringify(entry) + "\n");
  } catch {}
}

/** The copy check, written down for the cards. status: running, ok, fail, skip (the check itself could not run). */
function recorded(checks, root, sha, slug) {
  const started = Date.now(), report = { ran: [] };
  const base = { repo: root, sha, commits: (out(root, "rev-list", `@{u}..${sha}`) ?? sha).split("\n").filter(Boolean) };
  const write = (status, line = "") => record({ ...base, at: new Date().toISOString(), status, ran: report.ran, line, ms: Date.now() - started, pid: process.pid });
  write("running");
  try {
    const why = checks(root, sha, slug, report);
    write(!why ? "ok" : report.unrun ? "skip" : "fail", why);
    return why;
  } catch (e) {
    write("skip", String(e.message ?? e).slice(0, 160));
    throw e;
  }
}

const stopFile = () => join(aideHome(), "work", "autopush-stops.json");
const stops = () => { try { return JSON.parse(readFileSync(stopFile(), "utf8")); } catch { return []; } };
const save = (list) => { mkdirSync(join(stopFile(), ".."), { recursive: true }); writeFileSync(stopFile(), JSON.stringify(list.slice(-20))); };

/** The stops since `since` that nobody has told the user yet, as sentences; they are told once. */
export function takeStops(since) {
  const all = stops(), mine = all.filter((s) => s.at >= since);
  if (mine.length) save(all.filter((s) => s.at < since));
  return [...new Set(mine.map((s) => L(`${s.repo} 저장소 올리기를 멈췄어요. ${s.why}.`, `I stopped the push of ${s.repo}. ${s.why}.`)))];
}

/** status: skip (not a repo for this, or nothing waiting), pushed, stopped (told to the user). */
export function pushApproved(root, { allow = ALLOWED, visibility = ghVisibility, checks = defaultChecks, qa = qaMissing } = {}) {
  root = realpathSync(root);
  const slug = target(root, allow);
  if (!slug) return { status: "skip" };
  const n = ahead(root), sha = out(root, "rev-parse", "HEAD");
  if (!n || !sha) return { status: "skip" };
  const stop = (why) => {
    save([...stops(), { at: Date.now(), repo: slug.split("/")[1], why }]);
    return { status: "stopped", why };
  };
  try {
    // D89: every commit that needs QA has a QA pass (or the user's waiver) on record (verify.mjs)
    const noQa = qa(root);
    if (noQa.length) return stop(`${L(`QA 통과 기록이 없는 commit이 ${noQa.length}개 있어요`, `Commits with no QA pass on record: ${noQa.length}`)} (${noQa.slice(0, 3).map((c) => c.sha.slice(0, 7)).join(", ")})`);
    const seen = visibility(slug);
    if (seen !== "PRIVATE") return stop(seen ? L("비공개 저장소가 아니에요", "The repository is not private") : L("비공개 저장소인지 확인하지 못했어요", "Could not confirm the repository is private"));
    const hits = scanSecrets(root, `@{u}..${sha}`);
    if (hits.length) return stop(`${L(`키처럼 보이는 글이 ${hits.length}곳 있어요`, `Text that looks like a key, places: ${hits.length}`)} (${hits.slice(0, 3).map((h) => `${h.commit} ${h.file}`).join(", ")})`);
    const quoted = scanQuotes(root, `@{u}..${sha}`);
    if (quoted.length) return stop(`${L(`사용자 말을 그대로 인용한 줄이 ${quoted.length}곳 있어요`, `Lines that quote your own words: ${quoted.length}`)} (${quoted.slice(0, 3).map((h) => `${h.commit} ${h.file}`).join(", ")})`);
    const why = recorded(checks, root, sha, slug);
    if (why) return stop(why);
    const r = run(root, ["push", "--no-force", "--no-follow-tags", "origin", `${sha}:refs/heads/main`], 120_000);
    // another commit's push may have carried this one already
    if (r.status !== 0 && run(root, ["merge-base", "--is-ancestor", sha, "origin/main"]).status !== 0)
      return stop(`${L("올리기가 거절됐어요", "The push was refused")}: ${(r.stderr ?? "").trim().split("\n").pop()?.slice(0, 160) || L("시간이 지났어요", "timed out")}`);
    return { status: "pushed", n };
  } catch (e) {
    return stop(String(e.message ?? e).slice(0, 160));
  }
}

if (startedDirectly(import.meta.url)) {
  const [flag, repo] = process.argv.slice(2);
  if (!repo || !["--scan", "--push"].includes(flag)) { console.error("Usage: autopush.mjs --scan <repository> | --push <repository>"); process.exit(2); }
  const root = execFileSync("git", ["-C", repo, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  if (flag === "--scan") {
    const hits = scanSecrets(root, "@{u}..HEAD");
    console.log(`Unpushed commits: ${ahead(root)}, suspicious places: ${hits.length}`);
    for (const h of hits) console.log(`${h.commit} ${h.file} ${h.kind}`);
  } else {
    const r = pushApproved(root);
    console.log(JSON.stringify(r));
    if (r.status !== "pushed") process.exit(1);
  }
}
