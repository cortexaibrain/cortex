import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach } from "vitest";
import { createTables } from "../src/schema";

// Tests start from the real migration file, so it is checked too.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Every test starts from empty tables.
beforeEach(async () => {
  await createTables(env.DB); // in case a test dropped them
  await env.DB.batch(["projects", "tasks", "decisions", "log"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});
