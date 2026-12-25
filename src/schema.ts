// Table setup. Runs once per Worker instance (cheap: every statement is
// IF NOT EXISTS), so a database created by the Deploy button needs no manual
// migration step. migrations/0001_init.sql holds the same statements.

const STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', next_step TEXT NOT NULL DEFAULT '', blocked_on TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, owner TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'todo', waiting_on TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '', since TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS tasks_project ON tasks (project)`,
  `CREATE INDEX IF NOT EXISTS tasks_status ON tasks (status)`,
  `CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, date TEXT NOT NULL, project TEXT NOT NULL DEFAULT '', decision TEXT NOT NULL, why TEXT NOT NULL, decided_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS decisions_project ON decisions (project)`,
  `CREATE TABLE IF NOT EXISTS log (id TEXT PRIMARY KEY, date TEXT NOT NULL, project TEXT NOT NULL DEFAULT '', source TEXT NOT NULL, text TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS log_date ON log (date)`,
  `CREATE INDEX IF NOT EXISTS log_project ON log (project)`,
];

let ready: Promise<void> | null = null;

/** Run every CREATE ... IF NOT EXISTS statement (no caching). */
export const createTables = async (db: D1Database): Promise<void> => {
  await db.batch(STATEMENTS.map((sql) => db.prepare(sql)));
};

/** Create the tables if they are missing. Cached per Worker instance. */
export const ensureSchema = (db: D1Database): Promise<void> => {
  if (!ready) {
    ready = createTables(db).catch((err: unknown) => {
      ready = null; // retry on the next request
      throw err;
    });
  }
  return ready;
};
