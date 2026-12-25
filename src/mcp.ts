// Stateless MCP server over the Streamable HTTP transport.
// POST carries JSON-RPC; replies are plain JSON (allowed by the spec, works on
// every client). No sessions and no SSE stream, so no Durable Objects needed.
import { z } from "zod";
import { TOOLS, ToolError, callTool, type ToolContext } from "./tools";

export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const SERVER_INFO = { name: "cortex", title: "Cortex brain", version: "1.0.0" } as const;
export const INSTRUCTIONS =
  "Cortex is this person's shared memory across every AI they use (ChatGPT, Claude, Codex, Cursor, Gemini...). " +
  "1) At the start of a conversation or task, call get_overview first, and use search before asking the person something they may have told another AI. " +
  "2) When you finish work, make a decision, learn a preference, or hit a blocker, write it down: log_event, add_decision, add_task/update_task or upsert_project. " +
  "3) Every write needs a source: your own short tag, e.g. chatgpt, claude, claude-code, codex, cursor, gemini. " +
  "Never save passwords, API keys/tokens, card or bank numbers; Cortex refuses them.";

const MAX_BODY_BYTES = 1_000_000;

interface RpcMessage {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

type RpcResponse = Readonly<Record<string, unknown>>;

const ok = (id: RpcMessage["id"], result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const fail = (id: RpcMessage["id"], code: number, message: string): RpcResponse => ({
  jsonrpc: "2.0", id: id ?? null, error: { code, message },
});

export const CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
  "access-control-max-age": "86400",
};

export const json = (body: unknown, status = 200, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS_HEADERS, ...extra },
  });

const toolList = () =>
  Object.entries(TOOLS).map(([name, t]) => ({
    name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input, { io: "input" }),
    annotations: { readOnlyHint: !t.write, destructiveHint: false, idempotentHint: !t.write, openWorldHint: false },
  }));

const handleCall = async (ctx: ToolContext, params: Record<string, unknown> | undefined) => {
  const name = String(params?.name ?? "");
  try {
    const result = await callTool(ctx, name, params?.arguments);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: false };
  } catch (err) {
    if (err instanceof ToolError) return { content: [{ type: "text", text: err.message }], isError: true };
    console.error("tool failure", name, err instanceof Error ? err.message : "unknown error");
    return { content: [{ type: "text", text: "Internal error in Cortex; try again." }], isError: true };
  }
};

const negotiate = (asked: unknown): string =>
  (SUPPORTED_VERSIONS as readonly string[]).includes(String(asked)) ? String(asked) : SUPPORTED_VERSIONS[0];

const handleOne = async (ctx: ToolContext, msg: RpcMessage): Promise<RpcResponse | null> => {
  // Responses from the client (to server requests we never send) and notifications get no reply.
  if (msg.method === undefined) return null;
  const isNotification = msg.id === undefined;
  switch (msg.method) {
    case "initialize":
      return ok(msg.id, {
        protocolVersion: negotiate(msg.params?.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return isNotification ? null : ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, { tools: toolList() });
    case "tools/call":
      return ok(msg.id, await handleCall(ctx, msg.params));
    case "resources/list":
      return ok(msg.id, { resources: [] });
    case "resources/templates/list":
      return ok(msg.id, { resourceTemplates: [] });
    case "prompts/list":
      return ok(msg.id, { prompts: [] });
    default:
      if (isNotification) return null;
      return fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
};

const isRpc = (v: unknown): v is RpcMessage => {
  if (!v || typeof v !== "object") return false;
  const m = v as RpcMessage;
  if (m.jsonrpc !== "2.0") return false;
  return typeof m.method === "string" || (m.method === undefined && "id" in m && ("result" in m || "error" in m));
};

const readBody = async (req: Request): Promise<{ body: unknown } | { error: Response }> => {
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return { error: json(fail(null, -32600, "Request too large"), 413) };
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return { error: json(fail(null, -32600, "Request too large"), 413) };
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return { error: json(fail(null, -32700, "Parse error"), 400) };
  }
};

/** Handles an authenticated request to the MCP endpoint. */
export const handleMcp = async (ctx: ToolContext, req: Request): Promise<Response> => {
  if (req.method === "GET" || req.method === "DELETE") {
    // No server-initiated SSE stream and no sessions to end: the spec's answer is 405.
    return json(fail(null, -32000, "Method not allowed: this server is stateless; send JSON-RPC with POST."), 405, {
      allow: "POST",
    });
  }
  if (req.method !== "POST") return json(fail(null, -32000, "Method not allowed"), 405, { allow: "POST" });

  // MCP-Protocol-Version is not enforced: clients only ever send a version we
  // negotiated, and rejecting newer ones would break them for no benefit.
  const read = await readBody(req);
  if ("error" in read) return read.error;
  const batch = Array.isArray(read.body);
  const messages: unknown[] = batch ? (read.body as unknown[]) : [read.body];
  if (messages.length === 0 || !messages.every(isRpc)) return json(fail(null, -32600, "Invalid Request"), 400);

  const replies: RpcResponse[] = [];
  for (const m of messages) {
    const reply = await handleOne(ctx, m); // sequential: keeps writes in order
    if (reply) replies.push(reply);
  }
  if (replies.length === 0) return new Response(null, { status: 202, headers: CORS_HEADERS });
  return json(batch ? replies : replies[0]);
};
