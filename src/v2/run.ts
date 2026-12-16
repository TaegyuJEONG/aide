// One stateless model call through the Claude CLI: nothing carries over from the last turn.
// The tools come from Aide's own tool server under a set of their own (/mcp/<key>), so each session only sees its tools.
import { spawn } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_BIN, type Content } from "../claude.js";
import { AIDE_HOME } from "../aide-memory.js";

const PORT = Number(process.env.VS_DASHBOARD_PORT ?? 8820);
// Claude Code writes a session file per call. The work a call belongs to takes that file along when it closes (sessions.ts):
// calls made inside a job are filed under the job; the rest (the front's web search) are found by when they were made.
export const owner = new AsyncLocalStorage<{ ids: string[] }>();
export const loose: { id: string; at: number }[] = [];
export type Call = { name: string; input: any };
/** `seen` = everything the call's tools gave back (search results): what the model could have read, for checks in code. */
export type Shot = { text: string; calls: Call[]; ms: number; firstMs: number; turns: number; ctxFirst: number; ctxLast: number; readTotal: number; seen: string; error?: string };

export function oneShot(o: {
  model: string; system: string; content: Content; mcpKey?: string; allowedTools?: string[]; tools?: string;
  maxTurns?: number; cwd?: string; addDirs?: string[]; signal?: AbortSignal; onDelta?: (t: string) => void; timeoutMs?: number; env?: Record<string, string>; onTool?: (name: string, input: any) => void;
}): Promise<Shot> {
  const cwd = o.cwd ?? join(AIDE_HOME(), "work", "v2");
  mkdirSync(cwd, { recursive: true });
  const args = ["-p", "--model", o.model, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--system-prompt", o.system, "--tools", o.tools ?? "", "--setting-sources", "", "--strict-mcp-config", "--permission-mode", "dontAsk", "--max-turns", String(o.maxTurns ?? 6)];
  const sid = randomUUID();
  args.push("--session-id", sid);
  const mine = owner.getStore();
  if (mine) mine.ids.push(sid); else loose.push({ id: sid, at: Date.now() });
  if (o.mcpKey) args.push("--mcp-config", JSON.stringify({ mcpServers: { aide: { type: "http", url: `http://127.0.0.1:${PORT}/mcp/${encodeURIComponent(o.mcpKey)}` } } }));
  const allowed = [...(o.mcpKey ? ["mcp__aide"] : []), ...(o.allowedTools ?? [])];
  if (allowed.length) args.push("--allowedTools", ...allowed);
  for (const d of o.addDirs ?? []) args.push("--add-dir", d);
  const t0 = Date.now();
  return new Promise((resolve) => {
    const p = spawn(CLAUDE_BIN, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: "aide", ENABLE_TOOL_SEARCH: "false", MCP_TOOL_TIMEOUT: "900000", ...(o.env ?? {}) } });
    const out: Shot = { text: "", calls: [], ms: 0, firstMs: 0, turns: 0, ctxFirst: 0, ctxLast: 0, readTotal: 0, seen: "" };
    const seen = new Set<string>();
    let buf = "", err = "", finalText = "";
    const kill = () => { try { p.kill("SIGTERM"); } catch {} };
    o.signal?.addEventListener("abort", kill, { once: true });
    const timer = setTimeout(kill, o.timeoutMs ?? 600_000);
    p.stderr.on("data", (d) => (err = (err + d).slice(-1500)));
    p.stdout.on("data", (d) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let e: any; try { e = JSON.parse(line); } catch { continue; }
        if (e.type === "stream_event" && e.event?.delta?.type === "text_delta") {
          if (!out.firstMs) out.firstMs = Date.now() - t0;
          o.onDelta?.(e.event.delta.text);
        } else if (e.type === "assistant") {
          const u = e.message?.usage;
          if (u && !seen.has(e.message.id)) {
            seen.add(e.message.id); out.turns++;
            const ctx = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
            if (!out.ctxFirst) out.ctxFirst = ctx;
            out.ctxLast = ctx; out.readTotal += ctx;
          }
          for (const c of e.message?.content ?? []) {
            if (c.type === "tool_use") { out.calls.push({ name: String(c.name).split("__").pop()!, input: c.input }); o.onTool?.(String(c.name), c.input); }
            if (c.type === "text") out.text += c.text;
          }
        } else if (e.type === "user") {
          for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
            if (c.type !== "tool_result" || out.seen.length > 400_000) continue;
            out.seen += (typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x?.text ?? "").join("\n")) + "\n";
          }
        } else if (e.type === "result") {
          if (typeof e.result === "string") finalText = e.result;
          if (e.is_error) out.error = String(e.result ?? "error");
        }
      }
    });
    p.on("close", () => {
      clearTimeout(timer);
      out.ms = Date.now() - t0;
      if (finalText) out.text = finalText;
      if (!out.turns && !out.error) out.error = o.signal?.aborted ? "stopped" : err.trim().slice(-300) || "no answer";
      resolve(out);
    });
    p.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: o.content } }) + "\n");
    p.stdin.end();
  });
}
