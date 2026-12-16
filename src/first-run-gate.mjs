// PreToolUse hook for the first run's Claude Code (src/first-run-talk.ts), the same kind of hook as the side doors
// (cc/sidedoor.mjs) and the write guard (cc/guard.mjs). It sits on top of Claude Code's own sandbox, which the first run turns
// on with no network and no unsandboxed escape: every Bash command and whatever it starts (node, python, npm, git hooks)
// runs inside it, so nothing reaches the network or writes outside the project folder and temp folder (nor into a remote that
// is a folder on this Mac: denyWrite), whatever the command is written as.
// This hook turns down what the sandbox does not cover and says what to do instead:
//   - web tools and every connector tool (the first run uses none: anything sent in the user's name is the user's)
//   - a Bash call that asks to leave the sandbox (dangerouslyDisableSandbox)
//   - a Bash command that plainly sends something (git push, gh, curl, deploy …): the sandbox would stop it anyway; the
//     message tells Claude Code to stop and name the push, which Aide does itself (fixed git arguments) after the user's yes.
// decide() is the whole rule (scripts/test-first-run-talk.mts). Any error: no decision (the sandbox still holds).
import { startedDirectly } from "./cc/is-main.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ASK = "Aide: this would leave the Mac, and the user has not said yes. Do not try another way, and do not ask the user to change any setting. If it is sending saved changes, stop here, end your answer with one short plain-English question asking for a yes, and on the very last line print `OUTWARD: git push <remote> <branch>` (Aide does that push after the yes). Anything else that leaves the Mac: leave it, and say in one sentence that the user can do it later.";
export const SENDS = /(^|[;&|(`$\s])(git\s+(push|send-email|request-pull)|gh|curl|wget|ssh|scp|sftp|rsync|ftp|nc|telnet|vercel|netlify|wrangler|supabase|firebase|fly|flyctl|heroku|railway|aws|gcloud|az|docker\s+push|npm\s+publish|yarn\s+publish|pnpm\s+publish|twine|mail|sendmail|osascript)(\s|$)/;

/** null = no decision (Claude Code's own rules and the sandbox decide), else the deny reason. */
export function decide(input) {
  const tool = String(input?.tool_name ?? "");
  if (tool === "WebFetch" || tool === "WebSearch" || tool.startsWith("mcp__")) return ASK;
  if (tool === "Bash") {
    const ti = input?.tool_input ?? {};
    if (ti.dangerouslyDisableSandbox) return ASK;
    if (SENDS.test(String(ti.command ?? ""))) return ASK;
  }
  return null;
}

if (startedDirectly(import.meta.url)) {
  try {
    const why = decide(JSON.parse(readFileSync(0, "utf8") || "{}"));
    if (why) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } }));
  } catch {}
}
