import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { createTables } from "../src/schema";
import { mustTool, tool } from "./helpers";

const seed = async () => {
  await mustTool("upsert_project", { name: "Website Redesign", status: "drafting", source: "claude" });
  await mustTool("upsert_project", { name: "Book Launch", source: "chatgpt", blocked_on: "cover art" });
};

describe("projects", () => {
  it("upsert_project creates, then merges only the given fields", async () => {
    await seed();
    await mustTool("upsert_project", { id: "website-redesign", next_step: "pick fonts", source: "cursor" });
    const { project } = await mustTool("get_project", { id: "website-redesign" });
    expect(project.status).toBe("drafting");
    expect(project.next_step).toBe("pick fonts");
    expect(project.updated_by).toBe("cursor");
  });
  it("unknown id without a name fails clearly", async () => {
    const r = await tool("upsert_project", { id: "nope", source: "claude" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/give a name/);
  });
  it("get_project for an unknown id lists known projects", async () => {
    await seed();
    const r = await tool("get_project", { id: "zzz" });
    expect(!r.ok && r.error).toMatch(/No project "zzz".*website-redesign/);
  });
});

describe("tasks", () => {
  it("add, update, and show up in overview and project", async () => {
    await seed();
    const { task } = await mustTool("add_task", { project: "website-redesign", title: "Choose palette", owner: "me", due: "2027-01-05", source: "claude" });
    expect(task.id).toMatch(/^t-\d{8}-[0-9a-f]{6}$/);
    await mustTool("add_task", { project: "book-launch", title: "Email designer", owner: "codex", status: "waiting", waiting_on: "designer", source: "codex" });
    let o = await mustTool("get_overview");
    expect(o.open_tasks).toHaveLength(2);
    expect(o.waiting.map((t: any) => t.title)).toEqual(["Email designer"]);
    expect(o.project_stats["book-launch"]).toEqual({ todo: 0, doing: 0, waiting: 1, done: 0 });
    await mustTool("update_task", { id: task.id, status: "done", notes: "went with blue", source: "chatgpt" });
    o = await mustTool("get_overview");
    expect(o.open_tasks).toHaveLength(1);
    expect(o.recent_log.some((e: any) => e.text.includes("todo -> done") && e.source === "chatgpt")).toBe(true);
    const p = await mustTool("get_project", { id: "website-redesign" });
    expect(p.tasks[0].notes).toBe("went with blue");
  });
  it("add_task rejects an unknown project", async () => {
    const r = await tool("add_task", { project: "x", title: "t", owner: "me", source: "claude" });
    expect(!r.ok && r.error).toMatch(/No project/);
  });
  it("update_task rejects an unknown task and bad dates", async () => {
    await seed();
    expect((await tool("update_task", { id: "t-1", status: "done", source: "claude" })).ok).toBe(false);
    const { task } = await mustTool("add_task", { project: "book-launch", title: "a", owner: "me", source: "claude" });
    const r = await tool("update_task", { id: task.id, since: "Oct 30", source: "claude" });
    expect(!r.ok && r.error).toMatch(/YYYY-MM-DD/);
  });
  it("a since-only edit does not write to the log", async () => {
    await seed();
    const { task } = await mustTool("add_task", { project: "book-launch", title: "a", owner: "me", source: "claude" });
    const before = (await mustTool("get_project", { id: "book-launch" })).recent_log.length;
    await mustTool("update_task", { id: task.id, since: "2026-10-30", source: "claude" });
    const after = await mustTool("get_project", { id: "book-launch" });
    expect(after.recent_log.length).toBe(before);
    expect(after.tasks[0].since).toBe("2026-10-30");
  });
});

describe("decisions and log", () => {
  it("add_decision records why and who, with a default date", async () => {
    await seed();
    const { decision } = await mustTool("add_decision", { project: "book-launch", decision: "Self-publish", why: "keep rights", decided_by: "me", source: "gemini" });
    expect(decision.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const p = await mustTool("get_project", { id: "book-launch" });
    expect(p.decisions).toHaveLength(1);
    expect((await mustTool("get_overview")).recent_decisions[0].decision).toBe("Self-publish");
  });
  it("log_event works with and without a project", async () => {
    await seed();
    await mustTool("log_event", { text: "general note", source: "claude-code" });
    await mustTool("log_event", { project: "book-launch", text: "draft 2 done", source: "claude-code" });
    const o = await mustTool("get_overview");
    expect(o.recent_log[0].source).toBe("claude-code");
    const src = o.sources.find((s: any) => s.source === "claude-code");
    expect(src.writes_24h).toBe(2);
    expect(src.last_text).toBe("draft 2 done");
    expect((await tool("log_event", { project: "missing", text: "x", source: "claude" })).ok).toBe(false);
  });
});

describe("source tag", () => {
  const writes: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ["upsert_project", { name: "P" }],
    ["add_task", { project: "book-launch", title: "t", owner: "me" }],
    ["update_task", { id: "t-1", status: "done" }],
    ["add_decision", { decision: "d", why: "w" }],
    ["log_event", { text: "hello" }],
  ];
  it.each(writes)("%s requires a source", async (name, args) => {
    await seed();
    const r = await tool(name, args);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/source is required/);
  });
  it("rejects malformed tags and accepts free-form slugs (case-folded)", async () => {
    for (const bad of ["", "has space", "x".repeat(33), "-lead", "emoji🙂"]) {
      const r = await tool("log_event", { text: "hi", source: bad });
      expect(r.ok, bad).toBe(false);
    }
    for (const good of ["chatgpt", "claude", "claude-code", "codex", "cursor", "gemini", "my_bot.v2"]) {
      expect((await tool("log_event", { text: "hi", source: good })).ok, good).toBe(true);
    }
    const { event } = await mustTool("log_event", { text: "hi", source: "ChatGPT" });
    expect(event.source).toBe("chatgpt");
  });
});

describe("safety filter on writes", () => {
  it("blocks a card number, stores nothing, says why", async () => {
    await seed();
    const before = (await mustTool("get_overview")).recent_log.length;
    const r = await tool("log_event", { text: "my card is 4111 1111 1111 1111", source: "chatgpt" });
    expect(!r.ok && r.error).toMatch(/Not saved: field "text" looks like a payment card number/);
    expect(!r.ok && r.error).not.toContain("4111");
    expect((await mustTool("get_overview")).recent_log.length).toBe(before);
  });
  it("blocks API keys and passwords in any write field", async () => {
    await seed();
    const r1 = await tool("add_task", { project: "book-launch", title: "rotate", owner: "me", notes: "sk-proj-abcdefghijklmnopqrstuvwxyz123456", source: "claude" });
    expect(!r1.ok && r1.error).toMatch(/field "notes" looks like a password, API key or token/);
    const r2 = await tool("upsert_project", { id: "book-launch", summary: "password: hunter2!!", source: "claude" });
    expect(!r2.ok && r2.error).toMatch(/field "summary"/);
  });
  it("blocks writing the brain's own secret", async () => {
    const r = await tool("log_event", { text: `my link is /mcp/${env.BRAIN_SECRET}`, source: "claude" });
    expect(!r.ok && r.error).toMatch(/own secret lock/);
  });
  it("reads are not filtered (search for card-like text is allowed)", async () => {
    expect((await tool("search", { query: "4111 1111 1111 1111" })).ok).toBe(true);
  });
});

describe("search", () => {
  it("finds rows across tables, case-insensitively, with kinds", async () => {
    await seed();
    await mustTool("log_event", { project: "website-redesign", text: "Picked BLUE for the logo", source: "chatgpt" });
    await mustTool("add_decision", { decision: "Blue brand colour", why: "calm", source: "claude" });
    const r = await mustTool("search", { query: "blue" });
    expect(r.count).toBe(3); // the log entry, the decision, and the decision's auto log line
    expect(r.results.map((x: any) => x.kind).sort()).toEqual(["decision", "log", "log"]);
  });
  it("treats % and _ literally", async () => {
    await seed();
    await mustTool("log_event", { text: "growth was 50% this week", source: "claude" });
    expect((await mustTool("search", { query: "50%" })).count).toBe(1);
    expect((await mustTool("search", { query: "%%" })).count).toBe(0);
    expect((await mustTool("search", { query: "__" })).count).toBe(0);
  });
  it("respects limit and rejects too-short queries", async () => {
    await seed();
    for (let i = 0; i < 5; i += 1) await mustTool("log_event", { text: `repeat ${i}`, source: "claude" });
    expect((await mustTool("search", { query: "repeat", limit: 3 })).results).toHaveLength(3);
    expect((await tool("search", { query: "a" })).ok).toBe(false);
  });
});

describe("setup", () => {
  it("createTables builds the schema on an empty database", async () => {
    for (const t of ["projects", "tasks", "decisions", "log"]) await env.DB.prepare(`DROP TABLE ${t}`).run();
    await createTables(env.DB);
    const rows = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all<{ name: string }>();
    expect(rows.results.map((r) => r.name)).toEqual(expect.arrayContaining(["decisions", "log", "projects", "tasks"]));
    await createTables(env.DB); // idempotent
  });
  it("without BRAIN_SECRET the MCP endpoint is 503 and health still says ok", async () => {
    const bare = { DB: env.DB } as Parameters<typeof worker.fetch>[1];
    const res = await worker.fetch(new Request("https://x.dev/mcp/anything", { method: "POST", body: "{}" }), bare);
    expect(res.status).toBe(503);
    const health = await worker.fetch(new Request("https://x.dev/health"), bare);
    expect((await health.text()).startsWith("ok")).toBe(true);
  });
  it("a too-short BRAIN_SECRET is treated as not set", async () => {
    const weak = { DB: env.DB, BRAIN_SECRET: "short" } as Parameters<typeof worker.fetch>[1];
    const res = await worker.fetch(new Request("https://x.dev/mcp/short", { method: "POST", body: "{}" }), weak);
    expect(res.status).toBe(503);
  });
});
