// Facts from a project's own version history, for the practice form: when it began, how many versions were saved, where its code
// is kept, what it is written in. Read from the folder on this Mac by fixed git commands: no network, no hook, nothing written.
// Only what git knows: it says nothing about users, customers or money, and first-job-apply.ts takes none of that from here.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { hasGit } from "./first-run-talk.js";

const PUBLIC = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "git.sr.ht"]);
/** A remote on a well-known public host as a plain web address, built anew from host and path: a name, password or token in the
 *  address, or anything after "?", never comes along. "" for every other remote (a company's own server, a folder, an ssh name). */
export function publicRemote(raw: string): string {
  const t = raw.trim(), scp = /^(?:[^@/\s]+@)?([\w.-]+):(?!\/)([^\s?#]+)$/.exec(t);
  let host = "", path = "";
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) [, host, path] = scp;
  else try { const u = new URL(t); if (!/^(https?|ssh|git):$/.test(u.protocol)) return ""; host = u.hostname; path = u.pathname; } catch { return ""; }
  host = host.toLowerCase().replace(/^www\./, "");
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return PUBLIC.has(host) && /^~?[\w.-]+(?:\/[\w.-]+){1,5}$/.test(path) && !path.split("/").includes("..") ? `https://${host}/${path}` : "";
}

const LANG: Record<string, string> = { js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JavaScript", ts: "TypeScript", tsx: "TypeScript", mts: "TypeScript", py: "Python", swift: "Swift", rb: "Ruby", go: "Go",
  rs: "Rust", java: "Java", kt: "Kotlin", c: "C", h: "C", cpp: "C++", cc: "C++", cs: "C#", php: "PHP", html: "HTML", css: "CSS", scss: "CSS", vue: "Vue", svelte: "Svelte", dart: "Dart", ex: "Elixir", r: "R", sql: "SQL", sh: "Shell" };
const HIDE = /^\.|secret|credential|password|token|\.(pem|p12|key|keychain)$|^id_/i;

/** "" when the folder is not a git project of its own (one that only lies inside another one counts as none). */
export function gitFacts(cwd: string): string {
  if (!hasGit()) return "";
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none" };
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-C", cwd, "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-c", "log.showSignature=false", ...a], { encoding: "utf8", timeout: 5000, maxBuffer: 50_000_000, env });
    return r.status === 0 ? String(r.stdout).trim() : "";
  };
  try { if (realpathSync(git("rev-parse", "--show-toplevel")) !== realpathSync(cwd)) return ""; } catch { return ""; }
  const out: string[] = [];
  const remotes = git("config", "--get-regexp", "^remote\\..*\\.url$").split("\n").map((l) => /^remote\.(.+)\.url\s+(.+)$/.exec(l)).filter((m) => !!m).sort((a, b) => Number(b![1] === "origin") - Number(a![1] === "origin"));
  const address = remotes.map((m) => publicRemote(m![2])).find(Boolean);
  if (address) out.push(`Remote address: ${address}`);
  // a copy that holds only the newest versions does not know when the project began, or how many there were
  if (git("rev-parse", "--is-shallow-repository") === "false") {
    const first = git("log", "--max-parents=0", "--date=short", "--format=%ad", "HEAD").split("\n").filter((x) => /^\d{4}-\d\d-\d\d$/.test(x)).sort()[0];
    if (first) out.push(`First commit: ${first} (${new Date(`${first}T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" })})`);
    const count = git("rev-list", "--count", "HEAD");
    if (/^[1-9]\d*$/.test(count)) out.push(`Number of commits: ${count}`);
  }
  const files = git("ls-files").split("\n").filter(Boolean), by = new Map<string, number>();
  for (const f of files) { const l = /(^|\/)(node_modules|vendor|dist|build)\//.test(f) ? "" : LANG[/\.(\w+)$/.exec(f)?.[1]?.toLowerCase() ?? ""]; if (l) by.set(l, (by.get(l) ?? 0) + 1); }
  const langs = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4).map(([l]) => l);
  if (langs.length) out.push(`Main languages, by number of files: ${langs.join(", ")}`);
  const top = [...new Set(files.map((f) => f.split("/")[0]))].filter((n) => !HIDE.test(n)).slice(0, 20);
  if (top.length) out.push(`Top-level names: ${top.join(", ")}`);
  return out.join("\n");
}

/** The newest versions' own first lines, "2026-01-08 First version": [] when the folder is not a git project of its own. */
export function recentCommits(cwd: string, n: number): string[] {
  if (!hasGit()) return [];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none" };
  const git = (...a: string[]) => {
    const r = spawnSync("git", ["-C", cwd, "-c", "core.fsmonitor=false", "-c", "log.showSignature=false", ...a], { encoding: "utf8", timeout: 5000, maxBuffer: 1_000_000, env });
    return r.status === 0 ? String(r.stdout).trim() : "";
  };
  try { if (realpathSync(git("rev-parse", "--show-toplevel")) !== realpathSync(cwd)) return []; } catch { return []; }
  return git("log", `-${n}`, "--date=short", "--format=%ad %s").split("\n").filter(Boolean).map((l) => l.slice(0, 160));
}
