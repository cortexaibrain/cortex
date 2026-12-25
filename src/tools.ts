import { z } from "zod";
import { all, getById, likePattern, putRow, SEARCH_COLUMNS, TABLES } from "./db";
import { guardMessage, scan } from "./guard";
import * as S from "./schemas";
import type { Decision, LogEvent, Project, Task } from "./schemas";

export class ToolError extends Error {}

export interface ToolContext {
  readonly db: D1Database;
  readonly secret?: string;
  readonly timezone: string;
}

const RECENT_LOG = 15;
const OPEN_TASK_LIMIT = 200;
const DAY_MS = 86_400_000;

const now = (): string => new Date().toISOString();
const today = (timezone: string): string => {
  try {
    return new Date().toLocaleDateString("en-CA", { timeZone: timezone });
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};
const rand = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const datedId = (prefix: string, stamp: string): string => `${prefix}-${stamp.slice(0, 10).replace(/-/g, "")}-${rand()}`;
const slug = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || `p-${rand()}`;
const definedOnly = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

const appendLog = async (ctx: ToolContext, source: string, project: string, text: string): Promise<LogEvent> => {
  const date = now();
  const event: LogEvent = { id: `${date}-${rand()}`, date, project, source, text };
  await putRow(ctx.db, "log", event);
  return event;
};

const requireProject = async (ctx: ToolContext, id: string): Promise<Project> => {
  const p = await getById<Project>(ctx.db, "projects", id);
  if (p) return p;
  const ids = (await all<{ id: string }>(ctx.db, "SELECT id FROM projects ORDER BY id LIMIT 50")).map((x) => x.id);
  throw new ToolError(
    `No project "${id}". Known projects: ${ids.join(", ") || "none yet (create one with upsert_project)"}.`,
  );
};

interface SourceStat {
  readonly source: string;
  readonly writes_24h: number;
  readonly writes_30d: number;
  readonly last_at: string;
  readonly last_text: string;
}

const sourceStats = async (ctx: ToolContext): Promise<SourceStat[]> => {
  const dayAgo = new Date(Date.now() - DAY_MS).toISOString();
  const monthAgo = new Date(Date.now() - 30 * DAY_MS).toISOString();
  return all<SourceStat>(
    ctx.db,
    `SELECT source,
            SUM(CASE WHEN date >= ?1 THEN 1 ELSE 0 END) AS writes_24h,
            COUNT(*) AS writes_30d,
            MAX(date) AS last_at,
            (SELECT text FROM log l2 WHERE l2.source = log.source ORDER BY date DESC LIMIT 1) AS last_text
       FROM log WHERE date >= ?2 GROUP BY source ORDER BY last_at DESC`,
    dayAgo,
    monthAgo,
  );
};

export const getOverview = async (ctx: ToolContext) => {
  const [projects, openTasks, counts, recentLog, recentDecisions, sources] = await Promise.all([
    all<Project>(ctx.db, "SELECT * FROM projects ORDER BY updated_at DESC"),
    all<Task>(
      ctx.db,
      `SELECT * FROM tasks WHERE status != 'done'
        ORDER BY CASE status WHEN 'doing' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END,
                 CASE WHEN due = '' THEN '9999' ELSE due END, created_at LIMIT ?`,
      OPEN_TASK_LIMIT,
    ),
    all<{ project: string; status: string; n: number }>(
      ctx.db,
      "SELECT project, status, COUNT(*) AS n FROM tasks GROUP BY project, status",
    ),
    all<LogEvent>(ctx.db, "SELECT * FROM log ORDER BY date DESC, id DESC LIMIT ?", RECENT_LOG),
    all<Decision>(ctx.db, "SELECT * FROM decisions ORDER BY updated_at DESC LIMIT 5"),
    sourceStats(ctx),
  ]);
  const stats = Object.fromEntries(
    projects.map((p) => {
      const count = (s: string) => counts.find((c) => c.project === p.id && c.status === s)?.n ?? 0;
      return [p.id, { todo: count("todo"), doing: count("doing"), waiting: count("waiting"), done: count("done") }];
    }),
  );
  return {
    as_of: now(),
    projects,
    project_stats: stats,
    open_tasks: openTasks,
    waiting: openTasks.filter((t) => t.status === "waiting"),
    recent_decisions: recentDecisions,
    recent_log: recentLog,
    sources,
  };
};

const getProject = async (ctx: ToolContext, input: z.infer<typeof S.GetProjectInput>) => {
  const project = await requireProject(ctx, input.id);
  const [tasks, decisions, log] = await Promise.all([
    all<Task>(ctx.db, "SELECT * FROM tasks WHERE project = ? ORDER BY updated_at DESC", input.id),
    all<Decision>(ctx.db, "SELECT * FROM decisions WHERE project = ? ORDER BY updated_at DESC", input.id),
    all<LogEvent>(ctx.db, "SELECT * FROM log WHERE project = ? ORDER BY date DESC, id DESC LIMIT 25", input.id),
  ]);
  return { project, tasks, decisions, recent_log: log };
};

const upsertProject = async (ctx: ToolContext, input: z.infer<typeof S.UpsertProjectInput>) => {
  const { source, id: givenId, ...fields } = input;
  const id = givenId ?? slug(fields.name ?? "");
  const existing = await getById<Project>(ctx.db, "projects", id);
  if (!existing && !fields.name) throw new ToolError(`Project "${id}" does not exist; give a name to create it.`);
  const base: Project = existing ?? {
    id, name: "", status: "", owner: "", summary: "", next_step: "", blocked_on: "", updated_at: "", updated_by: source,
  };
  const project: Project = { ...base, ...definedOnly(fields), id, updated_at: now(), updated_by: source };
  await putRow(ctx.db, "projects", project);
  const changed = Object.keys(definedOnly(fields)).join(", ") || "touched";
  await appendLog(ctx, source, id, existing ? `Project updated (${changed})` : `Project created: ${project.name}`);
  return { project };
};

const addTask = async (ctx: ToolContext, input: z.infer<typeof S.AddTaskInput>) => {
  await requireProject(ctx, input.project);
  const stamp = now();
  const task: Task = {
    id: datedId("t", stamp),
    project: input.project, title: input.title, owner: input.owner, status: input.status,
    waiting_on: input.waiting_on ?? "", due: input.due ?? "", since: input.since ?? "", notes: input.notes ?? "",
    created_at: stamp, updated_at: stamp, updated_by: input.source,
  };
  await putRow(ctx.db, "tasks", task);
  await appendLog(ctx, input.source, task.project, `Task added: ${task.title} (owner ${task.owner}, ${task.status})`);
  return { task };
};

const updateTask = async (ctx: ToolContext, input: z.infer<typeof S.UpdateTaskInput>) => {
  const { id, source, ...fields } = input;
  const existing = await getById<Task>(ctx.db, "tasks", id);
  if (!existing) throw new ToolError(`No task "${id}". Use get_project or search to find task ids.`);
  const task: Task = { ...existing, ...definedOnly(fields), updated_at: now(), updated_by: source };
  await putRow(ctx.db, "tasks", task);
  // A start-date correction alone is metadata, not an event; keep it out of the log.
  const onlySince = Object.keys(definedOnly(fields)).every((k) => k === "since");
  if (!onlySince) {
    const what = fields.status && fields.status !== existing.status ? `${existing.status} -> ${fields.status}` : "edited";
    await appendLog(ctx, source, task.project, `Task ${what}: ${task.title}`);
  }
  return { task };
};

const logEvent = async (ctx: ToolContext, input: z.infer<typeof S.LogEventInput>) => {
  if (input.project) await requireProject(ctx, input.project);
  return { event: await appendLog(ctx, input.source, input.project ?? "", input.text) };
};

const addDecision = async (ctx: ToolContext, input: z.infer<typeof S.AddDecisionInput>) => {
  if (input.project) await requireProject(ctx, input.project);
  const stamp = now();
  const decision: Decision = {
    id: datedId("d", stamp),
    date: input.date ?? today(ctx.timezone), project: input.project ?? "", decision: input.decision,
    why: input.why, decided_by: input.decided_by, updated_at: stamp, updated_by: input.source,
  };
  await putRow(ctx.db, "decisions", decision);
  await appendLog(ctx, input.source, decision.project, `Decision: ${decision.decision}`);
  return { decision };
};

const KIND: Readonly<Record<(typeof TABLES)[number], string>> = {
  projects: "project", tasks: "task", decisions: "decision", log: "log",
};
const ORDER: Readonly<Record<(typeof TABLES)[number], string>> = {
  projects: "updated_at", tasks: "updated_at", decisions: "updated_at", log: "date",
};

const search = async (ctx: ToolContext, input: z.infer<typeof S.SearchInput>) => {
  const pattern = likePattern(input.query);
  const perTable = await Promise.all(
    TABLES.map(async (table) => {
      const where = SEARCH_COLUMNS[table].map((c) => `${c} LIKE ?1 ESCAPE '\\'`).join(" OR ");
      const rows = await all<Record<string, unknown>>(
        ctx.db, `SELECT * FROM ${table} WHERE ${where} ORDER BY ${ORDER[table]} DESC LIMIT ?2`, pattern, input.limit,
      );
      return rows.map((row) => ({ kind: KIND[table], ...row }));
    }),
  );
  const hits = perTable.flat();
  return { query: input.query, count: hits.length, results: hits.slice(0, input.limit) };
};

interface ToolDef {
  readonly description: string;
  readonly input: z.ZodObject;
  readonly write: boolean;
  readonly run: (ctx: ToolContext, input: never) => Promise<unknown>;
}

export const TOOLS: Readonly<Record<string, ToolDef>> = {
  get_overview: {
    description:
      "Start here, every session. All projects, open tasks (doing, todo, waiting), recent decisions, the latest log and which AIs wrote recently.",
    input: S.EmptyInput, write: false, run: (ctx) => getOverview(ctx),
  },
  get_project: {
    description: "One project with all its tasks, decisions and recent log.",
    input: S.GetProjectInput, write: false, run: getProject,
  },
  search: {
    description: "Case-insensitive text search across projects, tasks, decisions and the log. Use it before asking the person something they may already have told another AI.",
    input: S.SearchInput, write: false, run: search,
  },
  upsert_project: {
    description: "Create a project or update its fields (status, summary, next_step, blocked_on...). Only the fields you pass change. Requires source.",
    input: S.UpsertProjectInput, write: true, run: upsertProject,
  },
  add_task: {
    description: "Add a task to a project. owner = who should do it (the person, an AI tag like claude-code, or a name). Requires source.",
    input: S.AddTaskInput, write: true, run: addTask,
  },
  update_task: {
    description: "Change a task: status (todo/doing/waiting/done), owner, waiting_on, due, notes. Only the fields you pass change. Requires source.",
    input: S.UpdateTaskInput, write: true, run: updateTask,
  },
  add_decision: {
    description: "Record a decision, why it was made and who made it, so every AI follows it later. Requires source.",
    input: S.AddDecisionInput, write: true, run: addDecision,
  },
  log_event: {
    description: "Append a short note to the shared log (append-only). Use it when you finish work, learn a preference, or hit a blocker. Requires source.",
    input: S.LogEventInput, write: true, run: logEvent,
  },
};

const formatIssues = (error: z.ZodError): string =>
  error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");

export const callTool = async (ctx: ToolContext, name: string, args: unknown): Promise<unknown> => {
  const tool = TOOLS[name];
  if (!tool) throw new ToolError(`Unknown tool "${name}". Available: ${Object.keys(TOOLS).join(", ")}.`);
  const parsed = tool.input.safeParse(args ?? {});
  if (!parsed.success) throw new ToolError(`Invalid input: ${formatIssues(parsed.error)}`);
  if (tool.write) {
    const hit = scan(parsed.data, ctx.secret);
    if (hit) throw new ToolError(guardMessage(hit));
  }
  return tool.run(ctx, parsed.data as never);
};
