// What the core keeps no matter what a pack says (step 3 of the pack split, 2026-12-07). A pack can only ask for more care.
//   1. Sending, submitting, paying: the user's. The browser hand refuses send and pay buttons (v2/bin/ab SEND, PAY), the send
//      guard in the hand's tabs stops any press or script that would send (v2/sendguard.mjs, cdpmux.mjs), and a PreToolUse
//      hook closes the other doors to Chrome and Mail and refuses connector tools that send, post or pay (sidedoor.mjs),
//      as permit() does where it is asked.
//   2. A pack's role writes only in its own drawer inside Aide's memory (guard.mjs, a PreToolUse hook on Write/Edit that
//      Claude Code runs inside every subagent with its agent_type). Bash is not covered: its writes stay with the role's prompt.
//   3. A role gets only tools the core has and its pack declared (roleTools).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Connector tools that send something out in the user's name, or pay. Refused: the user does it (a draft is fine). */
// The tool's own name (after the server), lower-case, cut at _ and -: one of its words is a sending or paying verb.
// slack_send_message, chat_postMessage, create_payment_link are refused; list_events, create_draft, list_payments are not.
// The words live in sidedoor.mjs: its PreToolUse hook refuses the same tools even where an allow rule skips permit().
// @ts-ignore: a plain .mjs hook
import { sendsOut as sendsOutRule } from "./sidedoor.mjs";
export const sendsOut = (tool: string): boolean => sendsOutRule(tool);

/** Built-in tools a role may be given. */
/** Agent: a role may hand work on to another role or to Opus (nested subagents, up to three levels in Claude Code; 2026-12-09). */
export const BUILTIN = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch", "Agent"];
/** Core tools every role may be given (Aide's own MCP server), whatever pack it is in. remember still needs the user's yes,
 *  checked in code whoever calls it (memask.mjs), then Opus (memory-gate.ts). */
export const CORE = ["read_session", "look", "mac_script", "recall", "read_entry", "browse", "remember"];
/** Core tools every role gets even when its pack did not list them: seeing the screen and the browser rungs (section 03 'ladder', 2026-12-09) */
export const ALWAYS = ["browse"];

/** The tools a role is given: what it declared, kept only when the core has it and (for a pack tool) the pack declared it.
 *  have = the tool names Aide's MCP server serves to roles. */
export function roleTools(declared: string[], packTools: string[], have: string[]): { tools: string[]; dropped: string[] } {
  const tools: string[] = [], dropped: string[] = [];
  for (const t of declared) {
    if (BUILTIN.includes(t)) tools.push(t);
    else if ((CORE.includes(t) || packTools.includes(t)) && have.includes(t)) tools.push(`mcp__aide__${t}`);
    else dropped.push(t);
  }
  return { tools: [...new Set(tools)], dropped };
}

/** The write guard for one session's plugins: a hook in Aide's own plugin and the drawers it allows.
 *  plugins: plugin name → the drawer its roles may write in. */
export function writeGuard(selfDir: string, aideHome: string, plugins: Record<string, string>) {
  mkdirSync(join(selfDir, "hooks"), { recursive: true });
  const script = new URL("./guard.mjs", import.meta.url).pathname;
  writeFileSync(join(selfDir, "guard.json"), JSON.stringify({ aideHome, plugins }, null, 1));
  writeFileSync(join(selfDir, "hooks", "hooks.json"), JSON.stringify({
    description: "Aide core: a pack's role writes only in its own drawer",
    hooks: { PreToolUse: [{ matcher: "Write|Edit|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: `"${process.execPath}" "${script}" "${join(selfDir, "guard.json")}"`, timeout: 10 }] }] },
  }, null, 1));
}
