import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";

export const SECRET = env.BRAIN_SECRET;
export const BASE = "https://cortex.example.workers.dev";
export const PATH_URL = `${BASE}/mcp/${SECRET}`;

export const fetchWorker = (url: string, init?: RequestInit): Promise<Response> =>
  (exports as unknown as { default: { fetch: (r: Request) => Promise<Response> } }).default.fetch(new Request(url, init));

let nextId = 1;

export interface RpcReply {
  readonly result?: Record<string, unknown> & { content?: { text: string }[]; isError?: boolean };
  readonly error?: { code: number; message: string };
}

export const rpc = async (method: string, params?: unknown, url = PATH_URL, headers: Record<string, string> = {}) => {
  const res = await fetchWorker(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  return { status: res.status, body: (await res.json()) as RpcReply };
};

/** Calls a tool; returns parsed JSON on success, or the error text when isError. */
export const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const { body } = await rpc("tools/call", { name, arguments: args });
  const textOut = body.result?.content?.[0]?.text ?? "";
  if (body.result?.isError) return { ok: false as const, error: textOut };
  return { ok: true as const, data: JSON.parse(textOut) as Record<string, any> };
};

export const mustTool = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await tool(name, args);
  if (!r.ok) throw new Error(`${name} failed: ${r.error}`);
  return r.data;
};
