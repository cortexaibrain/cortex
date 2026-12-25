// D1 data access. Every query is parameterised; nothing user-supplied is ever
// concatenated into SQL.
import type { Decision, LogEvent, Project, Task } from "./schemas";

export const TABLES = ["projects", "tasks", "decisions", "log"] as const;
export type Table = (typeof TABLES)[number];

const COLUMNS: Readonly<Record<Table, readonly string[]>> = {
  projects: ["id", "name", "status", "owner", "summary", "next_step", "blocked_on", "updated_at", "updated_by"],
  tasks: ["id", "project", "title", "owner", "status", "waiting_on", "due", "since", "notes", "created_at", "updated_at", "updated_by"],
  decisions: ["id", "date", "project", "decision", "why", "decided_by", "updated_at", "updated_by"],
  log: ["id", "date", "project", "source", "text"],
};

/** Columns searched by the search tool (text only, no timestamps). */
export const SEARCH_COLUMNS: Readonly<Record<Table, readonly string[]>> = {
  projects: ["id", "name", "status", "owner", "summary", "next_step", "blocked_on", "updated_by"],
  tasks: ["id", "project", "title", "owner", "status", "waiting_on", "notes", "updated_by"],
  decisions: ["id", "project", "decision", "why", "decided_by", "updated_by"],
  log: ["project", "source", "text"],
};

type Row = Project | Task | Decision | LogEvent;

/** Insert or replace a whole row. */
export const putRow = async (db: D1Database, table: Table, row: Row): Promise<void> => {
  const cols = COLUMNS[table];
  const values = cols.map((c) => (row as unknown as Record<string, unknown>)[c] ?? "");
  const sql = `INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  await db.prepare(sql).bind(...values).run();
};

export const getById = async <T>(db: D1Database, table: Table, id: string): Promise<T | null> =>
  (await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first<T>()) ?? null;

export const all = async <T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> =>
  (await db.prepare(sql).bind(...params).all<T>()).results;

/** Escape % and _ so the user's query is matched literally inside LIKE. */
export const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
