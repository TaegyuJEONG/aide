// The stop guard (2026-12-07): a role never turns Aide off, restarts it, or replaces Aide.app. A PreToolUse hook on Bash and
// mac_script in a plugin of its own ("aide-core", next to the packs' plugins under one --plugin-dir), so Claude Code runs it in
// every subagent of the main. The rule is in stopguard.mjs. Since 2026-12-07 the main restarts only through mcp__aide__restart
// (src/restart.ts): its own restart commands are turned to that tool, and while a restart drains, a second hook on every tool
// turns each role's next call down so it writes what is left and ends.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// @ts-ignore: a plain .mjs hook
import { SEND_TOOL_MATCH, ROLE_CONNECTOR_MATCH } from "./sidedoor.mjs";
import { LADDER } from "./prompts.js";
// @ts-ignore: a plain .mjs hook
import { elapsedCommand } from "./durations.mjs";

export const CORE_PLUGIN = "aide-core";

/** the drain hook: a shell file test first, node only while a restart drains (AIDE_HOME/work/restart/drain.json, src/restart.ts) */
export function drainCommand(script: string, node = process.execPath): string {
  return `f="\${AIDE_HOME:-$HOME/.aide}/work/restart/drain.json"; [ -e "$f" ] && exec "${node}" "${script}" --drain; exit 0`;
}

/** Read / Grep / Glob: node runs sidedoor.mjs only when the input names Chrome's folder or its debugging address */
export function sideReadCommand(node = process.execPath): string {
  const script = new URL("./sidedoor.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *DevToolsActivePort*|*Google/Chrome*|*Google\\/Chrome*) printf '%s' "$i" | exec "${node}" "${script}" ;; esac; exit 0`;
}

/** a role's claude.ai connector tool (sidedoor.mjs roleConnector, D80): reading and drafts only. A shell test first: the main's
 *  calls (no "agent_id" in the input) end there, without node */
export function roleConnectorCommand(node = process.execPath): string {
  const script = new URL("./sidedoor.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *'"agent_id"'*) printf '%s' "$i" | exec "${node}" "${script}" ;; esac; exit 0`;
}

/** Grep / Glob over the whole Mac, the home folder, or a folder macOS guards (widesearch.mjs, 2026-12-09): a shell test first,
 *  node only when the input names / , /Users, /Volumes, ~, the home folder itself, or one of those folders */
export function wideReadCommand(node = process.execPath): string {
  const script = new URL("./widesearch.mjs", import.meta.url).pathname;
  const g = ["Documents", "Desktop", "Downloads", "Pictures", "Music", "Movies", "Library\\\"", "Library/Mobile Documents"].map((f) => `*"$HOME/${f}"*`).join("|");
  return `i=$(cat); case "$i" in *'"path":"/"'*|*'"path":"/Users"'*|*'"path":"/Users/"'*|*'"path":"/Volumes'*|*'"path":"/System/Volumes/Data'*|*'"path":"~'*|*'"path":"$HOME'*|*'"pattern":"/'*|*'"pattern":"~'*|*"\\"$HOME\\""*|*"\\"$HOME/\\""*|${g}) printf '%s' "$i" | exec "${node}" "${script}" ;; esac; exit 0`;
}

/** a role's Edit / Write whose file is the wide-search grant or history.jsonl: a shell test first, node only for those */
export function grantEditCommand(node = process.execPath): string {
  const script = new URL("./widesearch.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *'"agent_id"'*) case "$i" in *wide-ok*|*history.jsonl*) printf '%s' "$i" | exec "${node}" "${script}" ;; esac ;; esac; exit 0`;
}

/** the main's Bash: node runs background.mjs only when the call is not a role's (no "agent_id" in the input) */
export function mainShellCommand(node = process.execPath): string {
  const script = new URL("./background.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *'"agent_id"'*) exit 0 ;; esac; printf '%s' "$i" | exec "${node}" "${script}"`;
}

/** the main's SendMessage (continue.mjs, 2026-12-10): a role is continued only for the same work. A role's call ("agent_id"
 *  in the input) ends in the shell test, without node. */
export function continueCommand(node = process.execPath): string {
  const script = new URL("./continue.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *'"agent_id"'*) exit 0 ;; esac; printf '%s' "$i" | exec "${node}" "${script}"`;
}

/** a write or commit that may quote the user (quoteguard.mjs, D84): node runs only when the words are in the input, or the
 *  command is a commit (its message may sit in a file) */
export function quoteGuardCommand(node = process.execPath): string {
  const script = new URL("./quoteguard.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *사용자*|*"the user:"*|*commit*-F*|*commit*--file*) printf '%s' "$i" | exec "${node}" "${script}" ;; esac; exit 0`;
}

/** a role's Edit / Write (work board, D56): node runs workboard.mjs only inside a role ("agent_id" in the input). It asks for a
 *  plan before the first code edit and stops an edit of a file another running work has uncommitted lines in. */
export function boardEditCommand(node = process.execPath): string {
  const script = new URL("./workboard.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *'"agent_id"'*) printf '%s' "$i" | exec "${node}" "${script}" --hook ;; esac; exit 0`;
}

/** a role's Edit / Write (verify.mjs, D89): the criteria the user OK'd before the first change in a project repository, and
 *  nobody writes the QA record by hand. node runs inside a role ("agent_id") or when the file is the QA record. */
export function verifyEditCommand(node = process.execPath): string {
  const script = new URL("./verify.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *'"agent_id"'*|*qa.jsonl*|*send-yes.json*) printf '%s' "$i" | exec "${node}" "${script}" --hook ;; esac; exit 0`;
}

/** a role's end (work board): node runs workboard.mjs --stop only for a Coder */
export function boardStopCommand(node = process.execPath): string {
  const script = new URL("./workboard.mjs", import.meta.url).pathname;
  return `i=$(cat); case "$i" in *oder*) printf '%s' "$i" | exec "${node}" "${script}" --stop ;; esac; exit 0`;
}

/** the user's own projects (src/project-gate.mjs): the main and its helpers do not change them (a worker does, in its sandbox),
 *  and a folder switched off is not read. A shell test first: node only when there is such a project or a switch. */
export function ownProjectsCommand(node = process.execPath): string {
  const script = new URL("../project-gate.mjs", import.meta.url).pathname;
  return `h="\${AIDE_HOME:-$HOME/.aide}"; { [ -e "$h/work/project-guard.json" ] || [ -e "$h/me/claude-projects.json" ]; } && exec "${node}" "${script}" main; exit 0`;
}

export function writeStopGuard(root: string) {
  const dir = join(root, CORE_PLUGIN);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "hooks"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: CORE_PLUGIN, version: "0.1.0", description: "Aide core: a role never turns Aide off or restarts it; nobody reaches Chrome or Mail past the hand" }, null, 1));
  const script = new URL("./stopguard.mjs", import.meta.url).pathname, ladder = new URL("./ladder.mjs", import.meta.url).pathname;
  writeFileSync(join(dir, "hooks", "hooks.json"), JSON.stringify({
    description: "Aide core: a role never turns Aide off, restarts it, or replaces Aide.app",
    hooks: { PreToolUse: [
      // stopguard.mjs also checks the side doors to Chrome and Mail (sidedoor.mjs, 2026-12-07) and the connector tools that send
      { matcher: `Bash|mcp__aide__mac_script|mcp__aide__restart|${SEND_TOOL_MATCH}`, hooks: [{ type: "command", command: `"${process.execPath}" "${script}"`, timeout: 10 }] },
      // the main never waits in front for a role (background.mjs, D48): its Agent calls run in the background
      { matcher: "Agent", hooks: [{ type: "command", command: `"${process.execPath}" "${new URL("./background.mjs", import.meta.url).pathname}"`, timeout: 10 }] },
      // the main continues a role (SendMessage) only for the same work, never over a report the user has not heard
      // (continue.mjs): code-named continuations pass at once, the rest asks haiku once (at most 10 s, then it passes)
      { matcher: "SendMessage", hooks: [{ type: "command", command: continueCommand(), timeout: 20 }] },
      // the main's shell commands move to the background after 30 s, not stopped (background.mjs, D49). A role's call (agent_id
      // in the input) ends in the shell test, without node.
      { matcher: "Bash", hooks: [{ type: "command", command: mainShellCommand(), timeout: 10 }] },
      // a role's code edit: a plan first, and no edit of a file another running work has uncommitted lines in (workboard.mjs)
      { matcher: "Edit|Write|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: boardEditCommand(), timeout: 15 }] },
      // the pass criteria the user OK'd before a role's first change, and the QA record written only by verify.mjs (D89). The
      // same for the shell and the push without QA run inside stopguard.mjs (every Bash call).
      { matcher: "Edit|Write|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: verifyEditCommand(), timeout: 15 }] },
      // nobody writes the user's quoted words into a comment, a .md file or a commit message (quoteguard.mjs, D84)
      { matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: quoteGuardCommand(), timeout: 15 }] },
      // Read / Grep / Glob of Chrome's debugging address: a shell test first, node only when the words are there
      { matcher: "Read|Grep|Glob", hooks: [{ type: "command", command: sideReadCommand(), timeout: 10 }] },
      // a role's connector tool (a role that works as the main inherits them, D80): reading and drafts only (sidedoor.mjs)
      { matcher: ROLE_CONNECTOR_MATCH, hooks: [{ type: "command", command: roleConnectorCommand(), timeout: 10 }] },
      // Grep / Glob over the whole Mac or the home folder (widesearch.mjs): macOS asks the user for Documents, Photos … The
      // same rule for the shell runs inside stopguard.mjs (every Bash call, main and roles).
      { matcher: "Grep|Glob", hooks: [{ type: "command", command: wideReadCommand(), timeout: 10 }] },
      // a role's Edit / Write of the wide-search grant files or the history the user's yes is checked against (widegrant.mjs)
      { matcher: "Edit|Write|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: grantEditCommand(), timeout: 10 }] },
      // the user's own projects: changed only by their workers, a switched-off one read by nobody (src/project-gate.mjs)
      { matcher: "Agent|Task|Bash|Read|Grep|Glob|Edit|Write|MultiEdit|NotebookEdit|mcp__aide__mac_script", hooks: [{ type: "command", command: ownProjectsCommand(), timeout: 10 }] },
      // a restart draining (src/restart.ts): every tool of a role. Only a file test while nothing drains (no node start per call).
      { matcher: "*", hooks: [{ type: "command", command: drainCommand(script), timeout: 10 }] },
    ],
    // how long a role has been at its work (durations.mjs, 2026-12-09): after a tool, every 5 minutes at most, "N minutes since you took this on" and
    // that role's record line. A shell test first (inside a role, not told in the last 5 minutes); node only then.
    PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: elapsedCommand(), timeout: 10 }] }],
    // the ladder (ladder.mjs, chapter 03 'Ladder', 2026-12-09): a role that ends "blocked" before trying the rungs goes back to the next
    // one; an agent Aide did not write (general-purpose) is given the ladder rules when it starts
    // and a Coder that leaves its own uncommitted files commits them, or ends with a question, before it ends (workboard.mjs --stop)
    SubagentStop: [{ hooks: [{ type: "command", command: `"${process.execPath}" "${ladder}" --stop`, timeout: 10 }] },
      { hooks: [{ type: "command", command: boardStopCommand(), timeout: 15 }] }],
    SubagentStart: [{ hooks: [{ type: "command", command: `"${process.execPath}" "${ladder}" --start "${join(dir, "ladder.txt")}"`, timeout: 10 }] }],
    },
  }, null, 1));
  writeFileSync(join(dir, "ladder.txt"), LADDER);
}
