// Aide MCP: the running Aide daemon (8820) serves tools at /mcp (Streamable HTTP, JSON responses only).
// The hands (browser, desktop) exist only inside the daemon: the automation Chrome has just one connection, so a role session attaching separately would break it.
// So the front end (Haiku), the role sessions (Sonnet/Opus), and ordinary Claude Code all use the same hands and memory through this window.
import type { IncomingMessage, ServerResponse } from "node:http";

export type McpTool = { name: string; description: string; inputSchema: Record<string, any> };
export type McpResult = { text: string; image?: string }; // image = PNG base64
export type McpCall = (name: string, args: any) => Promise<McpResult>;

let tools: McpTool[] = [];
let call: McpCall = async (n) => ({ text: `Aide isn't ready yet (${n})` });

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
  if (id === undefined || id === null) return null; // Notifications (notifications/*) are not answered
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
      return ok({ content: [{ type: "text", text: `Error: ${err.message}` }], isError: true });
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown request: ${method}` } };
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse, key = "") {
  if (req.method === "GET") return res.writeHead(405).end(); // Server-initiated streams are not used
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
