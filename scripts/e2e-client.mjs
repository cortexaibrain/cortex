// End-to-end check with the official MCP SDK client against a running Cortex
// (default: `npx wrangler dev` on http://127.0.0.1:8787).
// Usage: BRAIN_SECRET=... node scripts/e2e-client.mjs [baseUrl]
// Two separate client sessions: one writes (as chatgpt), the other reads it back.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = (process.argv[2] ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const secret = process.env.BRAIN_SECRET;
if (!secret) {
  console.error("Set BRAIN_SECRET (the same value as in .dev.vars).");
  process.exit(2);
}

let failures = 0;
const check = (label, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!cond) failures += 1;
};
const textOf = (r) => r.content?.[0]?.text ?? "";
const jsonOf = (r) => JSON.parse(textOf(r));

const connect = async (name, url, headers) => {
  const client = new Client({ name, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), headers ? { requestInit: { headers } } : undefined);
  await client.connect(transport);
  return client;
};

// Session 1: "ChatGPT", secret in the URL path (like a custom connector).
const writer = await connect("chatgpt-sim", `${base}/mcp/${secret}`);
check("writer: server name is cortex", writer.getServerVersion()?.name === "cortex");
check("writer: instructions say get_overview first", /get_overview first/.test(writer.getInstructions() ?? ""));
const { tools } = await writer.listTools();
check("writer: 8 tools listed", tools.length === 8, tools.map((t) => t.name).join(","));
const wrote = await writer.callTool({ name: "log_event", arguments: { text: "picked blue for the logo", source: "chatgpt" } });
check("writer: log_event saved", !wrote.isError, textOf(wrote).slice(0, 80));
const blocked = await writer.callTool({ name: "log_event", arguments: { text: "card 4111 1111 1111 1111", source: "chatgpt" } });
check("writer: card number refused", blocked.isError === true && /payment card/.test(textOf(blocked)));
const noSource = await writer.callTool({ name: "log_event", arguments: { text: "hello" } });
check("writer: missing source refused", noSource.isError === true && /source is required/.test(textOf(noSource)));
await writer.close();

// Session 2: "Claude Code", secret as a bearer header on /mcp.
const reader = await connect("claude-code-sim", `${base}/mcp`, { Authorization: `Bearer ${secret}` });
const found = jsonOf(await reader.callTool({ name: "search", arguments: { query: "logo" } }));
const hit = found.results.find((r) => r.text === "picked blue for the logo");
check("reader: search finds the other session's note", Boolean(hit), hit ? `source=${hit.source}` : "");
check("reader: note is tagged chatgpt", hit?.source === "chatgpt");
const overview = jsonOf(await reader.callTool({ name: "get_overview", arguments: {} }));
check("reader: get_overview shows it in recent_log", overview.recent_log.some((e) => e.text === "picked blue for the logo"));
check("reader: get_overview lists chatgpt under sources", overview.sources.some((s) => s.source === "chatgpt"));
await reader.close();

// Wrong lock must not connect.
try {
  await connect("intruder", `${base}/mcp/not-the-secret`);
  check("intruder: wrong path secret rejected", false);
} catch {
  check("intruder: wrong path secret rejected", true);
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
