// What `run.mts --real` needs before it starts: the user's own Claude Code (found and signed in), and an environment that is
// theirs, without what an everyday Aide or a Claude Code session may have put in it.
import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Where Claude Code and gh are usually installed, after what the PATH says */
export const usual = (home) => [join(home, ".local/bin"), join(home, ".claude/local"), "/opt/homebrew/bin", "/usr/local/bin", join(home, ".npm-global/bin"), join(home, ".bun/bin")];
export function findProgram(name, path, home) {
  for (const d of [...String(path ?? "").split(delimiter), ...usual(home)].filter(Boolean)) {
    const f = join(d, name);
    try { accessSync(f, constants.X_OK); if (statSync(f).isFile()) return f; } catch {}
  }
  return "";
}

/** The user's own environment for the engine, less Aide's, Command Center's and a running Claude Code's settings */
export function ownEnv(from) {
  return Object.fromEntries(Object.entries(from).filter(([k]) => !/^(VS_|AIDE_|CC_|CLAUDE_CODE_|CLAUDECODE$)/.test(k)));
}

/** "" when Claude Code is there and signed in, else "missing" or "signedout" */
export function claudeState(bin, env) {
  if (!bin) return "missing";
  const r = spawnSync(bin, ["auth", "status"], { env, encoding: "utf8", timeout: 30_000 });
  if (r.error) return "missing";
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  try { return JSON.parse(r.stdout).loggedIn === false ? "signedout" : ""; } catch {}
  return /not logged in|please (run )?.{0,10}log ?in|logged ?in: ?no/i.test(out) ? "signedout" : "";
}

export const PROBLEM = {
  missing: ["Aide needs Claude Code", "Claude Code is not on this Mac. Install it from claude.com/claude-code, then open Terminal once, type claude, and sign in. This page goes on by itself."],
  signedout: ["Claude Code is signed out", "Open Terminal, type claude, and sign in. This page goes on by itself."],
};
export const problemPage = (state) => `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="4"><title>Aide beta</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#fff;font:18px/1.5 -apple-system,system-ui,sans-serif;text-align:center}main{max-width:480px;padding:24px}h1{font:500 32px/1.2 ui-serif,Georgia,serif}p{opacity:.8}</style>
<main><h1>${PROBLEM[state][0]}</h1><p>${PROBLEM[state][1]}</p></main>`;
