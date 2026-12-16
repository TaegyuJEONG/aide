// PreToolUse hook (safety.ts writeGuard): a pack's role writes only in its own drawer inside Aide's memory.
// stdin: Claude Code's hook input (tool_name, tool_input.file_path / notebook_path, agent_type "<plugin>:<role>" inside a subagent).
// argv[2]: guard.json {aideHome, plugins: {plugin: drawer}}. Prints a deny decision, or nothing (normal permissions).
// Outside Aide's memory it decides nothing. Aide's scratch (<home>/work) is open to every role. Any error: no decision.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

try {
  const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const input = JSON.parse(readFileSync(0, "utf8") || "{}");
  const who = String(input.agent_type ?? "");
  const plugin = who.includes(":") ? who.split(":")[0] : "";
  const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  const home = resolve(cfg.aideHome);
  const inside = (p, d) => p === d || p.startsWith(d + "/");
  const at = file ? resolve(String(input.cwd ?? home), String(file).replace(/^~(?=\/|$)/, process.env.HOME ?? "~")) : "";
  // the memory files themselves are written by nobody's Write/Edit, main included: only remember, which asks Opus first
  // (src/memory-gate.ts)
  if (at && inside(at, home) && !inside(at, resolve(home, "work")) && /\/(memories\.json|profile\.json|memory-(gate|held)\.jsonl|memory-ids\.json)$/.test(at)) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: "Aide: memory files are not written directly. Use remember (it asks Opus first)." } }));
  } else if (plugin && plugin in (cfg.plugins ?? {}) && file) {
    const p = resolve(String(input.cwd ?? home), String(file).replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
    const mine = resolve(cfg.plugins[plugin]);
    if (inside(p, home) && !inside(p, mine) && !inside(p, resolve(home, "work"))) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
        permissionDecisionReason: `Aide: the ${plugin} pack writes only in its own drawer (${mine}). Leave this file alone and tell the main what you wanted to change.` } }));
    }
  }
} catch {}
