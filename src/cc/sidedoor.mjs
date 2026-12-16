// The side doors (2026-12-07, layer 2 of the send guard; layer 1 is src/v2/sendguard.mjs in the hand's tabs): Aide's main and
// every role reach the user's Chrome only through the hand (one connection, cdpmux.mjs, where the guard lives). A PreToolUse
// hook in Aide's core plugin (stopguard.ts), so it holds whatever allow rule a session has, for the main and every subagent.
// Turned down:
//   - reading Chrome's debugging address (DevToolsActivePort, Chrome's profile folder), by Bash or Read / Grep / Glob
//   - connecting to the user's Chrome yourself: its debugging port (read from that file here), agent-browser --auto-connect,
//     the direct switch AIDE_AB_DIRECT, Aide's own page reads and tab moves (/mux/eval, /mux/activate, /mux/hand …), and
//     Aide's own Chrome's port (9444: applications are filled there, only through the hand)
//   - System Events clicks or keys in Chrome, Safari, Mail or Messages (named, or the app in front), synthetic input tools
//     (cliclick, pyautogui, CGEvent) aimed there, running JavaScript in Chrome / Safari by AppleScript, Mail / Messages "send"
//   - connector tools that send, post, submit or pay (safety.ts sendsOut, and mail send / reply / forward), the same rule as
//     permit() in cc/main.ts, now also where an allow rule would skip permit()
// A test Chrome of your own (--remote-debugging-port=<another port>, its own --user-data-dir) stays open to roles.
// decide() is the whole rule, tested in scripts/test-sidedoor.mts. Any error: no decision.
import { startedDirectly } from "./is-main.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** connector tools that send something out in the user's name, or pay (safety.ts imports this) */
export const VERBS = new Set(["send", "reply", "forward", "postmessage", "publish", "submit", "pay", "charge", "purchase", "checkout"]);
export const MONEY = /^create_?(payment|charge|invoice|order|checkout)/;
export function sendsOut(tool) {
  const m = /^mcp__[^_].*?__(.+)$/.exec(tool);
  if (!m) return false;
  const name = m[1].toLowerCase();
  return MONEY.test(name) || name.split(/[_-]+/).some((w, i, a) => VERBS.has(w) || (w === "post" && a[i + 1] === "message"));
}
export const SENDS_MAIL = /^mcp__[^_].*?(gmail|mail|outlook)[^_]*__(send\w*|reply\w*|forward\w*)$/i;
/** the hook's matcher for these connector tools (a cheap first cut; sendsOut decides) */
export const SEND_TOOL_MATCH = "mcp__.*([Ss]end|[Rr]eply|[Ff]orward|[Pp]ublish|[Ss]ubmit|[Pp]ay|[Cc]harge|[Pp]urchase|[Cc]heckout|[Pp]ost_?[Mm]essage).*";

/** Inside a role (2026-12-10, D80: a role that works as the main inherits the user's claude.ai connectors): a connector tool
 *  only reads or makes a draft. Anything else (delete, trash, push, merge, share, invite, update, create …) is the main's,
 *  which asks the user first. The tool's own name, cut at _ and -: a word in READS (get_events, search_threads, notion-fetch)
 *  or "draft" (create_draft) passes; a word in CHANGES wins over both (delete_draft); a name with neither is refused. "" =
 *  allowed, else why not. */
export const READS = new Set(["get", "list", "search", "read", "fetch", "query", "find", "describe", "view", "lookup", "retrieve", "count", "preview", "download", "export", "check", "suggest", "me", "whoami", "summarize"]);
export const CHANGES = new Set(["delete", "remove", "trash", "purge", "destroy", "erase", "empty", "clear", "push", "merge", "share", "unshare", "invite", "transfer", "revoke", "cancel", "respond", "accept", "decline", "move", "rename", "update", "edit", "modify", "write", "set", "create", "add", "upload", "copy", "batch"]);
export const ROLE_CONNECTOR_MATCH = "mcp__claude_ai_.*";
export function roleConnector(tool) {
  const m = /^mcp__claude_ai_[^_].*?__(.+)$/.exec(String(tool));
  if (!m) return "";
  const w = m[1].toLowerCase().split(/[_-]+/);
  if (w.some((x) => CHANGES.has(x)) && !(w.includes("draft") && w.every((x) => x === "draft" || x === "create" || READS.has(x)))) return "changes something";
  if (w.includes("draft") || w.some((x) => READS.has(x))) return "";
  return "is not a read";
}

const CHROME_DIR = /Application Support\/Google\/Chrome|DevToolsActivePort/i;
/** in a command: the folder's path, or the file named as a path or a string (a grep or git search for the word is not a read) */
const CHROME_DIR_CMD = /Application Support\/Google\/Chrome|\/DevToolsActivePort\b/i, CHROME_FILE_STR = /["'`]DevToolsActivePort["'`]/;
const APPS = /Google Chrome|\bChrome\b|\bChromium\b|\bSafari\b|\bMail\b|com\.apple\.mail|\bMessages\b|MobileSMS/i;
const INPUT = /\bkeystroke\b|\bkey ?code\b|\bkeyCode\b|\bclick\b|perform ?action|performAction|\bAXPress\b|\bAXConfirm\b|\bAXPick\b/i;
const SYNTH = /\bcliclick\b|\bpyautogui\b|CGEventPost|CGEventCreate(Mouse|Keyboard)Event|hs\.eventtap|\bxdotool\b/i;
const NAMES_APP = /process\s+"[^"]+"|processes\.byName\(|application\s+"[^"]+"|Application\(\s*["']/i;

/** the user's Chrome debugging port, or "" */
export function userPort() {
  try { return readFileSync(join(homedir(), "Library/Application Support/Google/Chrome/DevToolsActivePort"), "utf8").split("\n")[0].trim(); } catch { return ""; }
}
/** Aide's own Chrome's debugging port (src/v2/ab.ts DEDI_CDP) */
export const ownPort = () => process.env.AIDE_DEDICATED_CDP ?? process.env.VS_CDP_PORT ?? "9444";
/** the app in front, by name */
export function frontApp() {
  try {
    const asn = String(execFileSync("lsappinfo", ["front"], { timeout: 2000 })).trim();
    return /"LSDisplayName"="([^"]*)"/.exec(String(execFileSync("lsappinfo", ["info", "-only", "name", asn], { timeout: 2000 })))?.[1] ?? "";
  } catch { return ""; }
}

/** why this command or script must not run, or "" (o.port: the user's Chrome port, o.front(): the app in front; given in tests) */
export function check(raw, o = {}) {
  const t = String(raw ?? "").replace(/\\(.)/g, "$1").replace(/["']/g, ""); // "Application Support"/Google, Application\ Support: one way
  const search = /^\s*(grep|rg|git|ag)\b/.test(t);
  if (CHROME_DIR_CMD.test(t) || (!search && CHROME_FILE_STR.test(String(raw ?? "")))) return "reads Chrome's debugging address or profile folder";
  const port = o.port ?? userPort();
  if (port && new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\]):${port}\\b|--cdp[= ]+${port}\\b|AIDE_AB_CDP=${port}\\b|remote-debugging-port=${port}\\b|\\bconnect\\s+${port}\\b`).test(t)) return "connects to the user's Chrome directly";
  // Aide's own Chrome, where applications are filled (2026-12-08): a press made on its port, not through the hand, would carry
  // no hand stamp and pass for the user's own (sendguard.mjs HAND_TWIST)
  const own = o.ownPort ?? ownPort();
  if (own && new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\]):${own}\\b|--cdp[= ]+${own}\\b|AIDE_AB_CDP=${own}\\b|\\bconnect\\s+${own}\\b`).test(t)) return "connects to Aide's own Chrome directly";
  if (/--auto-connect\b|\bautoConnect\b/.test(t)) return "connects to the user's Chrome directly (auto-connect)";
  if (/\bAIDE_AB_DIRECT\b/.test(t)) return "the direct-connection switch";
  if (/(:\d{2,5}|\$\{?\w*MUX\w*\}?)\/mux\/(eval|activate|create|hand|close|drop)\b/i.test(t)) return "Aide's own tab controls (/mux/…)";
  // the rest are AppleScript / JXA: a mac_script, or a command that runs osascript (words in a message or a search are not)
  if (!o.script && !/\bosascript\b/.test(t)) return SYNTH.test(t) && !search && (APPS.test(t) || /\bactivate\b|open\s+-a/.test(t) || APPS.test((o.front ?? frontApp)())) ? "synthetic clicks or keys aimed at Chrome, Safari, Mail or Messages" : "";
  const front = () => (o.front ?? frontApp)();
  const aimed = () => APPS.test(t) || (!NAMES_APP.test(t) && APPS.test(front()));
  if (/System Events/i.test(t) && INPUT.test(t) && aimed()) return "clicks or keys in Chrome, Safari, Mail or Messages through System Events";
  if (SYNTH.test(t) && (APPS.test(t) || /\bactivate\b|open\s+-a/.test(t) || APPS.test(front()))) return "synthetic clicks or keys aimed at Chrome, Safari, Mail or Messages";
  if (/(Google Chrome|Chrome|Safari)/i.test(t) && /\bexecute\s*\(|\bexecute\b.*\bjavascript\b|do JavaScript|javascript:/i.test(t)) return "runs JavaScript in the browser through AppleScript";
  if (/(Application\(\s*(Mail|Messages)\s*\)|application\s+(Mail|Messages)\b|com\.apple\.(mail|MobileSMS))/i.test(t) && /\bsend\b/i.test(t)) return "sends from Mail or Messages";
  return "";
}

const deny = (why) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
const AIDE_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** the decision for one hook input, or null */
export function decide(input, o = {}) {
  const tool = String(input?.tool_name ?? ""), ti = input?.tool_input ?? {};
  if (SENDS_MAIL.test(tool)) return deny("Aide does not send mail. Leave it as a draft and tell the user, in one sentence, to send it themselves.");
  if (sendsOut(tool)) return deny("Aide does not send, post, submit or pay in the user's name. Prepare it (a draft) and tell the user, in one sentence, to do that step themselves.");
  if (input?.agent_id && roleConnector(tool)) return deny(`Aide: a role only reads and drafts with the user's connected services (this tool ${roleConnector(tool)}). Do not try another way: write in your end report, in one sentence, what should be done; the main asks the user.`);
  if (/^(Read|Grep|Glob)$/.test(tool)) {
    const p = [ti.file_path, ti.path, ti.pattern, ti.glob].filter(Boolean).join(" ");
    return CHROME_DIR.test(p.replace(/\\(.)/g, "$1")) ? deny("Aide: Chrome's debugging address and profile folder are not read. Use your browser hand (ats_map gives it) or look.") : null;
  }
  const text = String(ti.command ?? ti.script ?? "");
  if (!text) return null;
  // the script files a command runs count as the command (Aide's own code is not checked: it is what reaches Chrome)
  const files = ti.command ? (o.scriptsIn ?? (() => []))(text, String(input?.cwd ?? process.cwd())).filter((f) => !f.path?.startsWith(AIDE_ROOT + "/")).map((f) => f.text) : [];
  const why = [text, ...files].map((x) => check(x, { ...o, script: !ti.command })).find(Boolean);
  if (!why) return null;
  return deny(`Aide: this ${why}. Aide reaches the user's Chrome only through its browser hand, and sending, submitting and paying are the user's. `
    + `Do not try another way. If you need the page, use your hand (ats_map) or look; if something must be sent, stop and say the user sends it.`);
}

if (startedDirectly(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8") || "{}");
    const d = decide(input);
    if (d) process.stdout.write(JSON.stringify(d));
  } catch {}
}
