// 에이드의 뇌: 사용자 맥에 깔린 Claude Code를 그대로 실행한다 (구독 기본 사용량, 아키텍처 11절).
//   ClaudeSession  한 번 띄워 두고 계속 말을 주고받는 세션 (stream-json). 앞단(Haiku)과 역할 세션(Sonnet/Opus)이 쓴다.
//   claudeModel    Stagehand가 화면에서 요소를 찾을 때 부르는 generate() 어댑터 (한 번 실행, JSON 스키마).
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
      log?.(`  (Claude Code 세션 ${tag.slice(0, 8)}: TERM 뒤에도 남아 SIGKILL: ${left.join(", ")} → ${aideLeft(tag).length ? "아직 남음" : "끝남"})`);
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
  systemPrompt?: string; // 통째로 바꿈 (앞단)
  appendSystemPrompt?: string; // 덧붙임 (역할 세션: Claude Code 기본 + 우리 겹)
  tools?: string; // 기본 도구 목록. "" = 없음, "default" = 전부
  allowedTools?: string[];
  disallowedTools?: string[];
  addDirs?: string[];
  aideMcp?: boolean; // 에이드 도구(화면·손·기억) 연결
  bare?: boolean; // 사용자 설정·MCP·플러그인을 읽지 않음 (앞단을 가볍게)
  name?: string; // 세션 이름 (Claude in Chrome 탭 그룹 이름이 된다)
  chrome?: boolean; // Claude in Chrome 연결 (사용자가 평소 쓰는 Chrome 탭을 읽고 채운다)
  permissionMode?: string; // 기본 dontAsk (목록에 없는 도구는 조용히 거절). 작업 세션은 default + permissionPromptTool
  permissionPromptTool?: string; // 허용 목록 밖의 도구를 쓰려 할 때 이 MCP 도구에 묻는다 (에이드가 사용자에게 묻는다)
  viaAide?: boolean; // Aide.app의 자식으로 실행 (맥 폴더 권한을 Aide 것으로 받는다, 아키텍처 18절). sessionId가 있어야 한다
  sessionId?: string; // 세션 id를 정해 둔다: 작업 세션을 나중에 claude --resume <id>로 이어서 연다
  resume?: string; // 이 세션 id의 대화를 이어서 연다 (Aide를 다시 켜도 하던 일의 세션이 그대로)
  mcpUrl?: string; // 에이드 도구를 이 주소의 도구 묶음으로 (v2: 세션마다 /mcp/<key>)
  label?: string;
};

export type Content = string | ({ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } })[];
export type TurnResult = { text: string; ms: number; firstMs: number; cost?: number; tokens?: { input: number; output: number }; error?: string };

/** result 메시지의 usage → 화면 카운터용. 입력은 캐시로 읽고 쓴 것까지 합친다. */
function tokensOf(u: any): TurnResult["tokens"] {
  if (!u) return undefined;
  const input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  return { input, output: u.output_tokens ?? 0 };
}
export type TurnHooks = { onDelta?: (t: string) => void; onTool?: (name: string, input: any) => void; signal?: AbortSignal };

export class ClaudeSession {
  private p: ChildProcess | null = null;
  private input: Writable | null = null; // claude의 stdin (viaAide면 FIFO)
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
    // 묻지 않는다: 허용 목록에 없는 도구는 조용히 거절된다 (사람이 없는 세션이라 멈추지 않게)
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
      // open으로 Aide.app을 켜고 Aide가 claude를 자식으로 띄운다: 맥이 권한의 주인을 Aide로 본다.
      // open은 표준 입출력을 이을 수 없어서 이름 있는 파이프(FIFO) 둘로 주고받는다.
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

  /** 한 턴: 보내고 결과(result)까지 기다린다. 턴은 하나씩 순서대로. */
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

  /** 하던 턴 멈추기 */
  interrupt() {
    if (!this.p || !this.input) return;
    this.input.write(JSON.stringify({ type: "control_request", request_id: `int-${Date.now()}`, request: { subtype: "interrupt" } }) + "\n");
  }

  close() {
    this.input?.end();
    this.p?.kill();
    // viaAide: open을 죽여도 Aide와 claude는 남는다. Aide에 TERM을 보내면 claude에게 넘긴다 (세션 id로 찾는다)
    if (this.opts.viaAide && this.opts.sessionId) {
      const tag = this.opts.sessionId;
      spawnSync("pkill", ["-TERM", "-f", `MacOS/Aide --claude .*${tag}`]);
      setTimeout(() => { for (const pid of aideLeft(tag)) try { process.kill(pid, "SIGKILL"); } catch {} }, 3000).unref(); // as in claudeViaAide's stop
    }
    this.p = null;
    this.input = null;
  }
}

/** 한 번 실행해서 JSON 스키마에 맞는 답을 받는다 (Stagehand용). */
export function claudeJson(system: string, prompt: Content, schema: object, model = "haiku", timeoutMs = 60_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const p = spawn(
      CLAUDE_BIN,
      ["-p", "--model", model, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--system-prompt", system, "--json-schema", JSON.stringify(schema), "--tools", "", "--setting-sources", "", "--strict-mcp-config"],
      { stdio: ["pipe", "pipe", "pipe"], cwd: process.env.HOME },
    );
    const timer = setTimeout(() => p.kill(), timeoutMs);
    p.on("error", () => {}); // claude를 못 띄우면 close에서 실패로 (처리 안 한 error는 프로세스를 죽인다)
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

// Stagehand v4 generate() 어댑터. 메시지(글·그림)를 Claude 형식으로 바꿔 한 번 부른다.
async function generate(params: any) {
  if (params.tools?.length) throw new Error("tools가 있는 호출(agent 모드)은 지원하지 않아요.");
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
