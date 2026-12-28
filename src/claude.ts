// Aide's brain: runs the Claude Code installed on the user's Mac as is (subscription's included usage, architecture section 11).
//   ClaudeSession  a session launched once that keeps exchanging messages (stream-json). Used by the front agent (Haiku) and role sessions (Sonnet/Opus).
//   claudeModel    generate() adapter that Stagehand calls when finding elements on screen (single run, JSON schema).
import { L } from "./lang.mjs";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, constants, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";

export const CLAUDE_BIN = process.env.VS_CLAUDE ?? "claude";
const AIDE_APP = join(homedir(), "Applications/Aide.app");
export const AIDE_MCP_URL = `http://127.0.0.1:${process.env.VS_DASHBOARD_PORT ?? 8820}/mcp`;

/** Claude Code run by Aide.app: `open` starts Aide (LaunchServices makes it its own responsible process) and Aide starts claude
 *  as its child. macOS then asks Aide's permissions for whatever the session's tools touch (screen recording, microphone, folders).
 *  Run by node instead, a role's Bash `screencapture` made macOS ask "Node would like to record this computer screen and audio"
 *  (2026-12-06, tccd: responsible=node of `npm exec tsx`, accessing=/usr/sbin/screencapture, denied). Measured the same day with a
 *  probe printing responsibility_get_pid_responsible_for_pid from a Bash tool: via `open -n Aide.app --args --claude` → Aide;
 *  Aide's binary run directly (Contents/MacOS/Aide --claude) → still node. So `open` stays; running the binary does not help.
 *  open cannot pass pipes, so stdin/stdout are two named pipes (FIFO), and open passes no environment: `env` goes with --env.
 *  `tag` must appear in `args` (the session id): stop() finds this Aide by it. null when Aide.app is not installed. */
export type AideChild = { p: ChildProcess; stdin: Writable; stdout: Readable; err: () => string; stop: (log?: (s: string) => void) => void };
export function claudeViaAide(cwd: string, args: string[], env: Record<string, string>, tag: string): AideChild | null {
  if (!existsSync(AIDE_APP)) return null;
  const dir = mkdtempSync(join(tmpdir(), "aide-task-"));
  const inF = join(dir, "in"), outF = join(dir, "out"), errF = join(dir, "err.log");
  spawnSync("mkfifo", [inF, outF]);
  // a value with a line break cannot go through open's --env; what LaunchServices and the shell set per process stays theirs
  const pass = Object.entries(env).filter(([k, v]) => typeof v === "string" && !/[\r\n]/.test(v) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)
    && !/^(XPC_|__CF)/.test(k) && !["_", "PWD", "OLDPWD", "SHLVL"].includes(k));
  const p = spawn("open", ["-n", "-W", ...pass.flatMap(([k, v]) => ["--env", `${k}=${v}`]), AIDE_APP, "--stdin", inF, "--stdout", outF, "--stderr", errF, "--args", "--claude", cwd, ...args], { stdio: "ignore" });
  const stdin = createWriteStream(inF), stdout = createReadStream(outF);
  stdin.on("error", () => {}); stdout.on("error", () => {});
  p.on("exit", () => {
    // Aide ended before it opened the pipes: our side's open would wait forever. Open and close the other end once to free it
    for (const f of [inF, outF]) try { closeSync(openSync(f, constants.O_RDWR | constants.O_NONBLOCK)); } catch {}
    setTimeout(() => { stdin.destroy(); stdout.destroy(); rmSync(dir, { recursive: true, force: true }); }, 500);
  });
  const err = () => { try { return readFileSync(errF, "utf8").slice(-2000); } catch { return ""; } };
  // killing open leaves Aide and claude running: TERM to this Aide, which hands it to claude.
  // TERM is not enough (2026-12-16): four mains Aide "restarted" as stuck stayed alive, each Aide and its claude
  // (parent 1), and went on answering, starting the same QA four times and two coders on one folder. A main stuck on its
  // first turn read that turn once its stdin closed, and kept running. So 3 s after the TERM, whatever still carries this
  // tag (the Aide and its claude: the session id is in both command lines) gets SIGKILL, and `log` hears what was left.
  const stop = (log?: (s: string) => void) => {
    try { stdin.end(); } catch {}
    spawnSync("pkill", ["-TERM", "-f", `MacOS/Aide --claude .*${tag}`]);
    setTimeout(() => {
      const left = aideLeft(tag);
      if (!left.length) return;
      for (const pid of left) try { process.kill(pid, "SIGKILL"); } catch {}
      log?.(`  (Claude Code session ${tag.slice(0, 8)}: still alive after TERM, sent SIGKILL: ${left.join(", ")} → ${aideLeft(tag).length ? "still alive" : "ended"})`);
    }, 3000).unref();
  };
  return { p, stdin, stdout, err, stop };
}

/** pids of the Aide.app wrapper and the claude it started for this tag (a session id: unique, in both command lines) */
export function aideLeft(tag: string): number[] {
  if (!/^[A-Za-z0-9-]{8,}$/.test(tag)) return []; // a pattern must never be wide enough to reach the live Aide.app
  const out = (pat: string) => spawnSync("pgrep", ["-f", pat], { encoding: "utf8" }).stdout ?? "";
  return [...new Set([out(`MacOS/Aide --claude .*${tag}`), out(`MacOS/claude .*${tag}`)].join("\n").split("\n").map(Number).filter((n) => n > 1 && n !== process.pid))];
}

export type SessionOpts = {
  model: string;
  cwd: string;
  systemPrompt?: string; // Replaces entirely (front agent)
  appendSystemPrompt?: string; // Appends (role session: Claude Code default + our layer)
  tools?: string; // Built-in tool list. "" = none, "default" = all
  allowedTools?: string[];
  disallowedTools?: string[];
  addDirs?: string[];
  aideMcp?: boolean; // Connects Aide's tools (screen, hands, memory)
  bare?: boolean; // Don't read user settings, MCP or plugins (keeps the front agent light)
  name?: string; // Session name (becomes the Claude in Chrome tab group name)
  chrome?: boolean; // Claude in Chrome connection (reads and fills the Chrome tab the user normally uses)
  permissionMode?: string; // Default dontAsk (tools not on the list are silently refused). Work sessions use default + permissionPromptTool
  permissionPromptTool?: string; // When trying to use a tool outside the allow list, ask this MCP tool (Aide asks the user)
  viaAide?: boolean; // Run as a child of Aide.app (Mac folder permissions are received as Aide's, architecture section 18). sessionId is required
  sessionId?: string; // Fix the session id in advance: the work session is later resumed with claude --resume <id>
  resume?: string; // Resume the conversation of this session id (even after restarting Aide, the session for the ongoing task stays the same)
  mcpUrl?: string; // Point Aide's tools to the tool set at this address (v2: /mcp/<key> per session)
  label?: string;
};

export type Content = string | ({ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } })[];
export type TurnResult = { text: string; ms: number; firstMs: number; cost?: number; tokens?: { input: number; output: number }; error?: string };

/** usage in the result message → for the on-screen counter. Input includes what was read from and written to the cache. */
function tokensOf(u: any): TurnResult["tokens"] {
  if (!u) return undefined;
  const input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  return { input, output: u.output_tokens ?? 0 };
}
export type TurnHooks = { onDelta?: (t: string) => void; onTool?: (name: string, input: any) => void; signal?: AbortSignal };

export class ClaudeSession {
  private p: ChildProcess | null = null;
  private input: Writable | null = null; // claude's stdin (a FIFO if viaAide)
  private waiting: ((e: any) => void) | null = null;
  private hooks: TurnHooks = {};
  private queue: Promise<unknown> = Promise.resolve();
  constructor(readonly opts: SessionOpts) {}

  private args(): string[] {
    const o = this.opts;
    const a = ["-p", "--model", o.model, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
    if (o.systemPrompt !== undefined) a.push("--system-prompt", o.systemPrompt);
    if (o.appendSystemPrompt) a.push("--append-system-prompt", o.appendSystemPrompt);
    if (o.tools !== undefined) a.push("--tools", o.tools);
    if (o.chrome) a.push("--chrome");
    if (o.name) a.push("--name", o.name);
    if (o.bare) a.push("--setting-sources", "", "--strict-mcp-config");
    if (o.aideMcp || o.mcpUrl) a.push("--mcp-config", JSON.stringify({ mcpServers: { aide: { type: "http", url: o.mcpUrl ?? AIDE_MCP_URL } } }));
    // Don't ask: tools not on the allow list are silently refused (so that a session with no person present doesn't stall)
    a.push("--permission-mode", o.permissionMode ?? "dontAsk");
    if (o.permissionPromptTool) a.push("--permission-prompt-tool", o.permissionPromptTool);
    if (o.allowedTools?.length) a.push("--allowedTools", ...o.allowedTools);
    if (o.disallowedTools?.length) a.push("--disallowedTools", ...o.disallowedTools);
    for (const d of o.addDirs ?? []) a.push("--add-dir", d);
    if (o.resume) a.push("--resume", o.resume);
    else if (o.sessionId) a.push("--session-id", o.sessionId);
    return a;
  }

  start() {
    if (this.p && this.p.exitCode === null) return;
    mkdirSync(this.opts.cwd, { recursive: true });
    const env = { CLAUDE_CODE_ENTRYPOINT: "aide", MCP_TOOL_TIMEOUT: "900000", ENABLE_TOOL_SEARCH: "false" };
    let p: ChildProcess, input: Writable, output: Readable, errOf: () => string;
    if (this.opts.viaAide) {
      // Launch Aide.app with open, and Aide starts claude as a child: the Mac sees Aide as the owner of the permissions.
      // open can't connect standard input and output, so they are exchanged through two named pipes (FIFOs).
      if (!this.opts.sessionId) throw new Error("viaAide needs sessionId");
      const pass: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: process.env.LANG ?? "en_US.UTF-8", ...env };
      const c = claudeViaAide(this.opts.cwd, this.args(), pass, this.opts.sessionId);
      if (!c) throw new Error("viaAide needs ~/Applications/Aide.app");
      p = c.p; input = c.stdin; output = c.stdout; errOf = c.err;
    } else {
      p = spawn(CLAUDE_BIN, this.args(), { cwd: this.opts.cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
      input = p.stdin!;
      output = p.stdout!;
      let err = "";
      p.stderr!.on("data", (d) => (err = (err + d).slice(-2000)));
      errOf = () => err;
    }
    input.on("error", () => {});
    output.on("error", () => {});
    this.p = p;
    this.input = input;
    createInterface({ input: output }).on("line", (l) => {
      let e: any;
      try {
        e = JSON.parse(l);
      } catch {
        return;
      }
      if (e.type === "stream_event") {
        const d = e.event?.delta;
        if (d?.type === "text_delta" && d.text) this.hooks.onDelta?.(d.text);
      } else if (e.type === "assistant") {
        for (const c of e.message?.content ?? []) if (c.type === "tool_use") this.hooks.onTool?.(c.name, c.input);
      } else if (e.type === "result") {
        this.waiting?.(e);
      }
    });
    p.on("exit", (code) => {
      if (this.p === p) { this.p = null; this.input = null; }
      this.waiting?.({ type: "result", is_error: true, result: L(`Claude Code가 끝났어요 (코드 ${code}) ${errOf().trim().slice(-300)}`, `Claude Code ended (code ${code}) ${errOf().trim().slice(-300)}`) });
    });
  }

  /** One turn: send and wait until the result (result). Turns run one at a time, in order. */
  send(content: Content, hooks: TurnHooks = {}): Promise<TurnResult> {
    const run = async (): Promise<TurnResult> => {
      this.start();
      const t0 = Date.now();
      let firstMs = 0;
      let text = "";
      this.hooks = {
        ...hooks,
        onDelta: (d) => {
          if (!firstMs) firstMs = Date.now() - t0;
          text += d;
          hooks.onDelta?.(d);
        },
      };
      const done = new Promise<any>((r) => (this.waiting = r));
      const onAbort = () => this.interrupt();
      hooks.signal?.addEventListener("abort", onAbort, { once: true });
      this.input!.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
      const e = await done;
      hooks.signal?.removeEventListener("abort", onAbort);
      this.waiting = null;
      this.hooks = {};
      const final = typeof e.result === "string" ? e.result : text;
      return { text: final || text, ms: Date.now() - t0, firstMs, cost: e.total_cost_usd, tokens: tokensOf(e.usage), error: e.is_error ? String(e.result ?? "error") : undefined };
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  /** Stop the turn in progress */
  interrupt() {
    if (!this.p || !this.input) return;
    this.input.write(JSON.stringify({ type: "control_request", request_id: `int-${Date.now()}`, request: { subtype: "interrupt" } }) + "\n");
  }

  close() {
    this.input?.end();
    this.p?.kill();
    // viaAide: killing open leaves Aide and claude running. Sending TERM to Aide passes it on to claude (found by session id)
    if (this.opts.viaAide && this.opts.sessionId) {
      const tag = this.opts.sessionId;
      spawnSync("pkill", ["-TERM", "-f", `MacOS/Aide --claude .*${tag}`]);
      setTimeout(() => { for (const pid of aideLeft(tag)) try { process.kill(pid, "SIGKILL"); } catch {} }, 3000).unref(); // as in claudeViaAide's stop
    }
    this.p = null;
    this.input = null;
  }
}

/** Runs once and receives an answer matching the JSON schema (for Stagehand). */
export function claudeJson(system: string, prompt: Content, schema: object, model = "haiku", timeoutMs = 60_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const p = spawn(
      CLAUDE_BIN,
      ["-p", "--model", model, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--system-prompt", system, "--json-schema", JSON.stringify(schema), "--tools", "", "--setting-sources", "", "--strict-mcp-config"],
      { stdio: ["pipe", "pipe", "pipe"], cwd: process.env.HOME },
    );
    const timer = setTimeout(() => p.kill(), timeoutMs);
    p.on("error", () => {}); // If claude can't be launched, fail in close (an unhandled error kills the process)
    p.stdin!.on("error", () => {});
    let result: any = null;
    createInterface({ input: p.stdout! }).on("line", (l) => {
      try {
        const e = JSON.parse(l);
        if (e.type === "result") result = e;
      } catch {}
    });
    p.on("close", () => {
      clearTimeout(timer);
      if (!result || result.is_error) return reject(new Error(`${L("Claude 호출 실패", "The call to Claude failed")}: ${result?.result ?? L("응답 없음", "no answer")}`));
      if (result.structured_output) return resolve(result.structured_output);
      try {
        resolve(JSON.parse(String(result.result).replace(/^```(json)?|```$/g, "").trim()));
      } catch {
        reject(new Error(L(`JSON이 아니에요: ${String(result.result).slice(0, 200)}`, `Not JSON: ${String(result.result).slice(0, 200)}`)));
      }
    });
    p.stdin!.write(JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n");
    p.stdin!.end();
  });
}

// Stagehand v4 generate() adapter. Converts messages (text, images) to Claude format and calls once.
async function generate(params: any) {
  if (params.tools?.length) throw new Error("Calls with tools (agent mode) are not supported.");
  const parts: any[] = [];
  for (const m of params.messages ?? []) {
    for (const c of Array.isArray(m.content) ? m.content : [m.content]) {
      if (c.type === "text") parts.push({ type: "text", text: `${m.role === "assistant" ? "[assistant] " : ""}${c.text}` });
      else if (c.type === "image") parts.push({ type: "image", source: { type: "base64", media_type: c.mimeType ?? "image/png", data: c.data } });
    }
  }
  const structured = params.responseFormat?.type === "json_schema";
  const system = params.systemPrompt || "You are a precise browser automation assistant.";
  let text = "";
  let data: any;
  if (structured) {
    data = await claudeJson(system, parts, params.responseFormat.schema);
    text = JSON.stringify(data);
  } else {
    const s = new ClaudeSession({ model: "haiku", cwd: process.env.HOME ?? "/tmp", systemPrompt: system, tools: "", bare: true });
    text = (await s.send(parts)).text;
    s.close();
  }
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason: "end_turn",
    outputFormat: structured ? "json_schema" : "text",
    ...(structured ? { structuredContent: data } : {}),
  };
}

export const claudeModel = { generate };
