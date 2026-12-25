import { describe, expect, it } from "vitest";
import { BASE, PATH_URL, SECRET, fetchWorker, rpc } from "./helpers";

const initParams = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } };

describe("health and unknown paths", () => {
  it("GET /health returns ok without the lock", async () => {
    const res = await fetchWorker(`${BASE}/health`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
  it("root explains itself without revealing anything", async () => {
    const res = await fetchWorker(`${BASE}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(SECRET);
  });
  it("unknown paths are 404", async () => {
    expect((await fetchWorker(`${BASE}/admin`)).status).toBe(404);
    expect((await fetchWorker(`${BASE}/mcpx`)).status).toBe(404);
  });
});

describe("auth", () => {
  it("accepts the secret in the path", async () => {
    const { status, body } = await rpc("initialize", initParams);
    expect(status).toBe(200);
    expect(body.result?.protocolVersion).toBe("2025-06-18");
  });
  it("accepts the secret as a bearer header on /mcp", async () => {
    const { status, body } = await rpc("tools/list", {}, `${BASE}/mcp`, { authorization: `Bearer ${SECRET}` });
    expect(status).toBe(200);
    expect(Array.isArray(body.result?.tools)).toBe(true);
  });
  it("accepts a trailing slash and a URL-encoded path secret", async () => {
    expect((await rpc("ping", {}, `${PATH_URL}/`)).status).toBe(200);
    expect((await rpc("ping", {}, `${BASE}/mcp/${encodeURIComponent(SECRET)}`)).status).toBe(200);
  });
  it("wrong path secret is a plain 404 that leaks nothing", async () => {
    const res = await fetchWorker(`${BASE}/mcp/${SECRET}x`, { method: "POST", body: "{}" });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
  });
  it("a prefix of the secret is rejected", async () => {
    const res = await fetchWorker(`${BASE}/mcp/${SECRET.slice(0, 20)}`, { method: "POST", body: "{}" });
    expect(res.status).toBe(404);
  });
  it("wrong bearer is 401", async () => {
    const res = await fetchWorker(`${BASE}/mcp`, { method: "POST", headers: { authorization: "Bearer nope" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });
  it("missing auth is 401", async () => {
    const res = await fetchWorker(`${BASE}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
  });
  it("the secret in a query string is not accepted", async () => {
    const res = await fetchWorker(`${BASE}/mcp?key=${SECRET}`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
  });
  it("nested paths under /mcp are rejected", async () => {
    const res = await fetchWorker(`${BASE}/mcp/${SECRET}/extra`, { method: "POST", body: "{}" });
    expect(res.status).toBe(404);
  });
});

describe("MCP streamable HTTP transport", () => {
  it("initialize returns server info, tools capability and instructions", async () => {
    const { body } = await rpc("initialize", initParams);
    const r = body.result as Record<string, any>;
    expect(r.serverInfo.name).toBe("cortex");
    expect(r.capabilities.tools).toBeDefined();
    expect(r.instructions).toMatch(/get_overview first/);
    expect(r.instructions).toMatch(/source/);
    expect(r.instructions).toMatch(/log_event/);
  });
  it("negotiates down to a supported version for unknown ones", async () => {
    const { body } = await rpc("initialize", { ...initParams, protocolVersion: "1999-01-01" });
    expect(body.result?.protocolVersion).toBe("2025-11-25");
  });
  it("notifications get 202 with no body", async () => {
    const res = await fetchWorker(PATH_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });
  it("tools/list lists the eight tools with object schemas", async () => {
    const { body } = await rpc("tools/list");
    const tools = body.result?.tools as { name: string; inputSchema: { type: string; required?: string[] } }[];
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["add_decision", "add_task", "get_overview", "get_project", "log_event", "search", "update_task", "upsert_project"],
    );
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
    const writes = ["add_decision", "add_task", "log_event", "update_task", "upsert_project"];
    for (const name of writes) expect(tools.find((t) => t.name === name)!.inputSchema.required).toContain("source");
  });
  it("unknown method is -32601; ping works", async () => {
    expect((await rpc("nope")).body.error?.code).toBe(-32601);
    expect((await rpc("ping")).body.result).toEqual({});
  });
  it("empty resources and prompts lists for clients that ask", async () => {
    expect((await rpc("resources/list")).body.result).toEqual({ resources: [] });
    expect((await rpc("prompts/list")).body.result).toEqual({ prompts: [] });
  });
  it("parse error is 400 / -32700", async () => {
    const res = await fetchWorker(PATH_URL, { method: "POST", body: "{not json" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe(-32700);
  });
  it("invalid request is 400 / -32600", async () => {
    const res = await fetchWorker(PATH_URL, { method: "POST", body: JSON.stringify({ hello: 1 }) });
    expect(res.status).toBe(400);
  });
  it("batches return an array of replies", async () => {
    const res = await fetchWorker(PATH_URL, {
      method: "POST",
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ]),
    });
    const body = (await res.json()) as { id: number }[];
    expect(body.map((r) => r.id)).toEqual([1, 2]);
  });
  it("GET and DELETE on the endpoint are 405 with Allow: POST", async () => {
    for (const method of ["GET", "DELETE"]) {
      const res = await fetchWorker(PATH_URL, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });
  it("GET without the lock is still 404, not 405", async () => {
    expect((await fetchWorker(`${BASE}/mcp/wrong`, { method: "GET" })).status).toBe(404);
  });
  it("CORS preflight is answered", async () => {
    const res = await fetchWorker(PATH_URL, { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toMatch(/authorization/);
  });
  it("oversized bodies are refused", async () => {
    const res = await fetchWorker(PATH_URL, { method: "POST", body: "x".repeat(1_000_001) });
    expect(res.status).toBe(413);
  });
});
