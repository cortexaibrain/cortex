// Cortex: a personal AI brain. Remote MCP server on Cloudflare Workers + D1.
//   GET  /health          -> "ok" (no lock needed)
//   POST /mcp/<secret>    -> MCP, secret in the URL (ChatGPT, Claude connectors)
//   POST /mcp             -> MCP, Authorization: Bearer <secret>
import { bearerFrom, pathSecretFrom, secretConfigured, secretMatches } from "./auth";
import { CORS_HEADERS, handleMcp, json } from "./mcp";
import { ensureSchema } from "./schema";

export interface Env {
  readonly DB: D1Database;
  readonly BRAIN_SECRET?: string;
  readonly TIMEZONE?: string;
}

const text = (body: string, status = 200): Response =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...CORS_HEADERS },
  });

const notFound = (): Response => text("Not found", 404);
const unauthorized = (): Response =>
  json({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="cortex"' });

const health = (env: Env): Response =>
  secretConfigured(env.BRAIN_SECRET)
    ? text("ok")
    : text("ok\n(Cortex is running, but BRAIN_SECRET is not set yet or is shorter than 32 characters. Add it in Settings > Variables and Secrets.)");

const ROOT_TEXT =
  "Cortex brain is running.\n" +
  "Your brain link is this address followed by /mcp/ and your secret (BRAIN_SECRET).\n" +
  "Health check: /health\n";

/** Which secret the request presents, or "not-mcp" if the path is not an MCP endpoint. */
const presentedSecret = (req: Request, pathname: string): string | null | "not-mcp" => {
  if (pathname === "/mcp" || pathname === "/mcp/") return bearerFrom(req);
  if (pathname.startsWith("/mcp/")) return pathSecretFrom(pathname);
  return "not-mcp";
};

const route = async (req: Request, env: Env): Promise<Response> => {
  const { pathname } = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (pathname === "/health") return health(env);
  if (pathname === "/" && (req.method === "GET" || req.method === "HEAD")) return text(ROOT_TEXT);

  const presented = presentedSecret(req, pathname);
  if (presented === "not-mcp") return notFound();
  if (!secretConfigured(env.BRAIN_SECRET)) {
    return json({ error: "Cortex is not set up yet: add the BRAIN_SECRET secret (32+ characters) in the Worker's Settings > Variables and Secrets." }, 503);
  }
  const isBearerRoute = pathname === "/mcp" || pathname === "/mcp/";
  if (!(await secretMatches(presented, env.BRAIN_SECRET))) return isBearerRoute ? unauthorized() : notFound();

  await ensureSchema(env.DB);
  return handleMcp({ db: env.DB, secret: env.BRAIN_SECRET, timezone: env.TIMEZONE || "UTC" }, req);
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env);
    } catch (err) {
      console.error("request failed", err instanceof Error ? err.message : "unknown error");
      return json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error in Cortex; try again." } }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
