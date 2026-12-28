// Does a tool call change something? One rule for the three places that ask it: the restart check (src/restart.ts
// stillChanging: a role is never cut in the middle of a change), the detach wrap (detach.mjs: a role's changing shell runs
// outside its session) and the step gate (steps.mjs: steps are declared before the first change).

/** a tool that only reads: cutting it loses nothing (the resumed role reads again) */
export const READ_ONLY = new Set(["Read", "Glob", "Grep", "WebSearch", "WebFetch", "ToolSearch", "look", "read_session", "recall", "read_entry",
  "read_posting", "company", "ats_map", "salary", "essay_basis", "TodoWrite", "TaskList", "TaskGet"]);

const READS = /^(ls|cat|head|tail|wc|grep|rg|find|ps|pgrep|stat|file|which|echo|pwd|date|diff|du|test|sleep|sed -n|awk|sort|uniq|cut|tr|jq|python3 -c|git (status|log|diff|show|branch|rev-parse))\b/;
/** Aide's own bookkeeping (step records, task board, time taken): quick, safe to repeat, nothing of the work changes */
const BOOKKEEPING = /^node\s+(\S*\/)?(steps|workboard|durations)\.mjs(\s|$)/;

/** reading commands only (ls, cat, grep, git status/log/diff, ps …): nothing changes if it is cut */
export function readOnlyCommand(command) {
  // quoted words go first: a step's name or a search pattern may hold ; | & >. A quoted script path keeps its name.
  const bare = String(command ?? "").replace(/"([^"\n]*\.mjs)"|'([^'\n]*\.mjs)'/g, (_, a, b) => (a ?? b).replace(/\s/g, "_"))
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "Q").replace(/\d?>\s*\/dev\/null|\d>&\d/g, "");
  if (/>/.test(bare) || /\s-(delete|exec)\b|\bsed\s+-i/.test(bare)) return false;
  const parts = bare.split(/\s*(?:&&|\|\||;|\||\n|&)\s*/).map((p) => p.replace(/^cd\s+\S+$/, "").trim()).filter(Boolean);
  return !!parts.length && parts.every((p) => READS.test(p) || BOOKKEEPING.test(p));
}

/** f: {name, input} */
export function changing(f) {
  const n = String(f.name).split("__").pop();
  if (READ_ONLY.has(n)) return false;
  if (n === "Bash") return !readOnlyCommand(String(f.input?.command ?? f.input?.script ?? "").trim());
  return true;
}
