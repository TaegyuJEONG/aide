// What Aide can reach for a form: the user's own folders, and GitHub through the `gh` tool they signed in to (plus git in the
// project). Everything is read, nothing is written there. Kept by Aide itself (<Aide home>/me/reach.json): only what the user
// answered "yes" to here, and the programs' sites they said they signed in to.
//
// The sample walk (scripts/preview, a throwaway home) has no Mac questions of its own, so its pop-ups play them: AIDE_SAMPLE_MAC=1.
// That gate is off whenever the home is the account's real one, so it can never be on in Aide.app or in a --real start.
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import * as P from "./aide-paths.js";
import * as C from "./first-job-core.js";

/** This is the account's own home folder, not a test's or the preview's */
export const realHome = () => { try { return realpathSync(homedir()) === realpathSync(userInfo().homedir); } catch { return true; } };
export const sample = () => process.env.AIDE_SAMPLE_MAC === "1" && !realHome();

type Reach = { opened?: string[]; signed?: string[] };
const file = () => join(P.meDir(), "reach.json");
const read = (): Reach => { try { return JSON.parse(readFileSync(file(), "utf8")); } catch { return {}; } };
const keep = (p: Partial<Reach>) => C.write(file(), { ...read(), ...p });
const opened = (what: string) => !!read().opened?.includes(what);

// ---------------------------------------------------------------- folders

/** The Mac (or the file system) says no to reading this */
export const refusedError = (e: unknown) => ["EPERM", "EACCES"].includes((e as NodeJS.ErrnoException)?.code ?? "");
/** The folder is really tried. A folder that is not there is not "locked". */
export function locked(cwd: string): boolean {
  if (sample() && (process.env.AIDE_SAMPLE_CLOSED ?? "").split(":").includes(cwd) && !opened("files")) return true;
  try { readdirSync(cwd); return false; } catch (e) { return refusedError(e); }
}

// ---------------------------------------------------------------- git and GitHub

/** The gh tool. In the account's own home also where Homebrew puts it: an app started by macOS has a short PATH. */
function ghBin(): string {
  if (process.env.VS_GH) return process.env.VS_GH;
  const dirs = [...(process.env.PATH ?? "").split(":"), ...(realHome() ? ["/opt/homebrew/bin", "/usr/local/bin"] : [])];
  for (const d of dirs) { if (!d) continue; const f = join(d, "gh"); try { accessSync(f, constants.X_OK); return f; } catch {} }
  return "";
}
function gh(args: string[], timeoutMs = 10_000): string | null {
  const bin = ghBin();
  if (!bin) return null;
  try { return execFileSync(bin, args, { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"], cwd: homedir(), env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" } }); }
  catch { return null; }
}
/** gh is there and signed in */
export const github = (): boolean => gh(["auth", "status", "--hostname", "github.com"]) !== null;
/** Only the sample walk can show a sign-in pop-up for GitHub: on a real Mac the user signs in with gh themselves. */
export const canConnect = () => sample();

export type Profile = { login: string; name: string; url: string; repos: number; bio: string; location: string };
export function profile(): Profile | null {
  if (!github()) return null;
  try {
    const u = JSON.parse(gh(["api", "user"]) ?? "");
    return typeof u?.login === "string" && /^[\w-]{1,39}$/.test(u.login)
      ? { login: u.login, name: String(u.name ?? ""), url: `https://github.com/${u.login}`, repos: Number(u.public_repos) || 0, bio: String(u.bio ?? ""), location: String(u.location ?? "") } : null;
  } catch { return null; }
}

/** git in the project, only when the project is a repository of its own. No hook or monitor of that folder runs. */
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false", ...args], { encoding: "utf8", timeout: 5000, maxBuffer: 10_000_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none" } });
  return r.status === 0 ? String(r.stdout).trim() : "";
}
const own = (cwd: string) => { try { return realpathSync(git(cwd, "rev-parse", "--show-toplevel")) === realpathSync(cwd); } catch { return false; } };
/** "owner/name" of the project's repository on github.com, or "" */
function slug(cwd: string): string {
  const urls = git(cwd, "config", "--get-regexp", "^remote\\..*\\.url$").split("\n").sort((a, b) => Number(b.startsWith("remote.origin.")) - Number(a.startsWith("remote.origin.")));
  for (const l of urls) { const m = /^\S+\s+(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(l); if (m) return m[1]; }
  return "";
}
export type Issue = { number: number; title: string; url: string };
export function openIssues(cwd: string): Issue[] {
  const repo = own(cwd) ? slug(cwd) : "";
  if (!repo) return [];
  try {
    const list = JSON.parse(gh(["issue", "list", "-R", repo, "--state", "open", "--limit", "20", "--json", "number,title,url"]) ?? "[]");
    return (Array.isArray(list) ? list : []).filter((x) => Number(x?.number) && x?.title).map((x) => ({ number: Number(x.number), title: C.oneLine(x.title, 120), url: String(x.url ?? "") }));
  } catch { return []; }
}
/** What the project's history and GitHub say: when it began, its releases, what is still open. "" when there is nothing. */
export function githubText(cwd: string): string {
  if (!own(cwd)) return "";
  const out: string[] = [];
  if (git(cwd, "rev-parse", "--is-shallow-repository") === "false") {
    const first = git(cwd, "log", "--max-parents=0", "--date=short", "--format=%ad", "HEAD").split("\n").filter((x) => /^\d{4}-\d\d-\d\d$/.test(x)).sort()[0];
    if (first) out.push(`First version: ${first} (${new Date(`${first}T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" })})`);
  }
  const repo = slug(cwd);
  if (!repo) return out.join("\n");
  try {
    const rel = (JSON.parse(gh(["release", "list", "-R", repo, "--limit", "100", "--json", "name,tagName,isDraft"]) ?? "null") as { name?: string; tagName?: string; isDraft?: boolean }[] | null)?.filter((r) => !r.isDraft);
    if (rel?.length) out.push(`Releases: ${rel.length}`, `Latest release: ${C.oneLine(rel[0].name || rel[0].tagName, 80)}`);
  } catch {}
  const issues = openIssues(cwd);
  if (issues.length) out.push(`Open issues: ${issues.length}`, ...issues.slice(0, 5).map((i) => `- ${i.title}`));
  return out.join("\n");
}

// ---------------------------------------------------------------- answers to "can I?"

/** The user said yes. On a real Mac there is nothing to switch: the folder and gh are tried again where they are used. */
export function open(what: "files" | "github") { keep({ opened: [...new Set([...(read().opened ?? []), what])] }); }
/** The programs' sites the user has signed in to, in Aide's browser (the user said so) */
export const signed = (program: string) => !!read().signed?.includes(program);
export const sign = (program: string) => keep({ signed: [...new Set([...(read().signed ?? []), program])] });
/** The Mac's or GitHub's own question comes up. The sample walk draws it. On a real Mac macOS asks by itself when a folder is
 *  read, and GitHub has no question Aide can put up: the answer is what can be read now, so nothing is left waiting. */
export function askFor(what: string) {
  if (sample()) return writeFileSync(join(P.meDir(), "permissions-ask.json"), JSON.stringify({ ask: what, at: new Date().toISOString() }));
  const cwd = C.jobNow()?.project?.cwd;
  C.act({ do: "reach", id: what, text: (what === "github" ? github() : !!cwd && !locked(cwd)) ? "open" : "shut" });
}
