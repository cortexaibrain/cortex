import { z } from "zod";

export const TASK_STATUSES = ["todo", "doing", "waiting", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

const text = (max: number) => z.string().trim().max(max);
const id = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "use lowercase letters, digits and dashes");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

export const SOURCE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;

/** Who is writing: a short free-form slug such as chatgpt, claude, claude-code, codex, cursor, gemini. */
export const Source = z
  .string({ error: "source is required: pass your own short tag, e.g. chatgpt, claude, claude-code, codex, cursor or gemini" })
  .trim()
  .toLowerCase()
  .regex(SOURCE_PATTERN, "source must be a short lowercase tag (1-32 chars: letters, digits, dash, dot, underscore), e.g. chatgpt, claude-code, cursor")
  .describe("Required. Your own short tag, e.g. chatgpt, claude, claude-code, codex, cursor, gemini.");

export const GetProjectInput = z.object({ id: id.describe("Project id, e.g. website-redesign") });

export const UpsertProjectInput = z.object({
  id: id.optional().describe("Existing project id to update. Omit to create one (the id is made from name)."),
  name: text(120).min(1).optional(),
  status: text(300).optional().describe("One-line current status"),
  owner: text(60).optional(),
  summary: text(2000).optional(),
  next_step: text(500).optional(),
  blocked_on: text(300).optional().describe("What it is waiting for. Empty string clears it."),
  source: Source,
});

export const AddTaskInput = z.object({
  project: id,
  title: text(300).min(1),
  owner: text(60).describe("Who should do it: me (the person), an AI tag like claude-code, or a name"),
  status: z.enum(TASK_STATUSES).default("todo"),
  waiting_on: text(200).optional(),
  due: isoDate.optional(),
  since: isoDate.optional().describe("When this really started (YYYY-MM-DD), if earlier than today"),
  notes: text(2000).optional(),
  source: Source,
});

export const UpdateTaskInput = z.object({
  id,
  title: text(300).min(1).optional(),
  owner: text(60).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  waiting_on: text(200).optional(),
  due: z.union([isoDate, z.literal("")]).optional(),
  since: isoDate.optional().describe("When this really started (YYYY-MM-DD)"),
  notes: text(2000).optional(),
  source: Source,
});

export const LogEventInput = z.object({
  project: id.optional().describe("Project id; omit for a general event"),
  text: text(1000).min(1),
  source: Source,
});

export const AddDecisionInput = z.object({
  project: id.optional(),
  decision: text(500).min(1),
  why: text(1000).min(1),
  decided_by: text(60).default("").describe("Who decided, e.g. me or a person's name"),
  date: isoDate.optional().describe("Defaults to today"),
  source: Source,
});

export const SearchInput = z.object({
  query: text(200).min(2),
  limit: z.number().int().min(1).max(100).default(30),
});

export const EmptyInput = z.object({});

export interface Stamp {
  readonly updated_at: string;
  readonly updated_by: string;
}

export interface Project extends Stamp {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly owner: string;
  readonly summary: string;
  readonly next_step: string;
  readonly blocked_on: string;
}

export interface Task extends Stamp {
  readonly id: string;
  readonly project: string;
  readonly title: string;
  readonly owner: string;
  readonly status: TaskStatus;
  readonly waiting_on: string;
  readonly due: string;
  readonly since: string;
  readonly notes: string;
  readonly created_at: string;
}

export interface Decision extends Stamp {
  readonly id: string;
  readonly date: string;
  readonly project: string;
  readonly decision: string;
  readonly why: string;
  readonly decided_by: string;
}

export interface LogEvent {
  readonly id: string;
  readonly date: string;
  readonly project: string;
  readonly source: string;
  readonly text: string;
}
