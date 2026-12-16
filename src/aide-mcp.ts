// 에이드 MCP: 돌고 있는 에이드 데몬(8820)이 /mcp로 도구를 내준다 (Streamable HTTP, JSON 응답만).
// 손(브라우저·데스크톱)은 데몬 안에만 있다: 자동화 Chrome에는 연결이 하나뿐이라, 역할 세션이 따로 붙으면 깨진다.
// 그래서 앞단(Haiku)도, 역할 세션(Sonnet/Opus)도, 평소 Claude Code도 이 창구로 같은 손과 기억을 쓴다.
import type { IncomingMessage, ServerResponse } from "node:http";

export type McpTool = { name: string; description: string; inputSchema: Record<string, any> };
export type McpResult = { text: string; image?: string }; // image = PNG base64
export type McpCall = (name: string, args: any) => Promise<McpResult>;

let tools: McpTool[] = [];
let call: McpCall = async (n) => ({ text: `에이드가 아직 준비되지 않았어요 (${n})` });

export function setMcp(t: McpTool[], c: McpCall) {
  tools = t;
  call = c;
}

// Named tool sets (/mcp/<key>): each v2 session (front turn, worker) gets its own set and knows who is calling.
const sets = new Map<string, { tools: McpTool[]; call: McpCall }>();
export function registerMcp(key: string, t: McpTool[], c: McpCall) { sets.set(key, { tools: t, call: c }); }
export function unregisterMcp(key: string) { sets.delete(key); }

async function body(req: IncomingMessage): Promise<any> {
  let s = "";
  for await (const chunk of req) s += chunk;
  return s ? JSON.parse(s) : null;
}

async function answer(msg: any, key = ""): Promise<any | null> {
  const set = key ? sets.get(key) : { tools, call };
  if (!set) return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32001, message: `no tool set ${key}` } };
  const { id, method, params } = msg ?? {};
  if (id === undefined || id === null) return null; // 알림(notifications/*)에는 답하지 않는다
  const ok = (result: any) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize")
    return ok({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "aide", version: "0.6.0" } });
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: set.tools });
  if (method === "tools/call") {
    try {
      const r = await set.call(params?.name, params?.arguments ?? {});
      const content: any[] = [{ type: "text", text: r.text }];
      if (r.image) content.push({ type: "image", data: r.image, mimeType: "image/png" });
      return ok({ content, isError: /^(BLOCKED|오류)/.test(r.text) });
    } catch (err: any) {
      return ok({ content: [{ type: "text", text: `오류: ${err.message}` }], isError: true });
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `모르는 요청: ${method}` } };
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse, key = "") {
  if (req.method === "GET") return res.writeHead(405).end(); // 서버가 먼저 보내는 스트림은 쓰지 않는다
  if (req.method === "DELETE") return res.writeHead(200).end();
  try {
    const msg = await body(req);
    const out = Array.isArray(msg) ? (await Promise.all(msg.map((m: any) => answer(m, key)))).filter(Boolean) : await answer(msg, key);
    if (!out || (Array.isArray(out) && !out.length)) return res.writeHead(202).end();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
  } catch (err: any) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: err.message } }));
  }
}
