import { z } from "zod";

/**
 * A task is work with one or more planned phases. It ends in one of two ways:
 * completed (every phase is done) or stopped (ended early, with a reason).
 */
export const TaskStatusSchema = z.enum(["in_progress", "paused", "stopped", "completed"]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskPhaseStatusSchema = z.enum(["pending", "active", "done"]);
export type TaskPhaseStatus = z.infer<typeof TaskPhaseStatusSchema>;

/** Hours without an update before a task in progress is stale. */
export const DEFAULT_STALE_AFTER_HOURS = 48;
/** Days a task may stay paused without a resumeAt before it is stale. */
export const PAUSED_STALE_DAYS = 7;

export const TaskLinkSchema = z.object({
  label: z.string().trim().min(1).max(120),
  url: z
    .string()
    .max(2048)
    .regex(/^(https?|t3-thread|slack|vector):\/\/\S+$/i, "Use an http(s), t3-thread, slack or vector:// URL. Put a local file path in the note or result"),
});
export type TaskLink = z.infer<typeof TaskLinkSchema>;

const KeySchema = z.string().trim().min(1).max(240);
const PhaseKeySchema = z.string().trim().min(1).max(80);
const LinksSchema = z.array(TaskLinkSchema).max(24);
const NoteSchema = z.string().trim().min(1).max(4000);
const TimeSchema = z.string().datetime({ offset: true });

export const TaskPhaseInputSchema = z.object({
  /** Stable id within the task. Defaults to a slug of the title. */
  key: PhaseKeySchema.optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
}).strict();
export type TaskPhaseInput = z.infer<typeof TaskPhaseInputSchema>;

export const StartTaskInputSchema = z.object({
  key: KeySchema,
  title: z.string().trim().min(1).max(240),
  goal: z.string().trim().min(1).max(2000),
  bodyMd: z.string().max(40000).optional(),
  owner: z.string().trim().min(1).max(120),
  threadUrl: TaskLinkSchema.shape.url.optional(),
  phases: z.array(TaskPhaseInputSchema).min(1).max(40),
  links: LinksSchema.optional(),
  staleAfterHours: z.number().int().min(1).max(24 * 90).default(DEFAULT_STALE_AFTER_HOURS),
  by: z.string().trim().min(1).max(120).optional(),
}).strict();
export type StartTaskInput = z.infer<typeof StartTaskInputSchema>;

export const TaskPhasePatchSchema = z
  .object({
    key: PhaseKeySchema,
    status: TaskPhaseStatusSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional(),
    /** What was done. Required to finish a phase. */
    result: NoteSchema.optional(),
    /** Added to the phase's links; a known URL gets the new label. */
    links: LinksSchema.optional(),
  })
  .strict();

export const UpdateTaskInputSchema = z
  .object({
    status: TaskStatusSchema.optional(),
    /** Progress, or the reason for a pause, a stop or a plan change. */
    note: NoteSchema.optional(),
    phases: z.array(TaskPhasePatchSchema).max(40).optional(),
    addPhases: z.array(TaskPhaseInputSchema).max(40).optional(),
    removePhases: z.array(PhaseKeySchema).max(40).optional(),
    links: LinksSchema.optional(),
    title: z.string().trim().min(1).max(240).optional(),
    goal: z.string().trim().min(1).max(2000).optional(),
    bodyMd: z.string().max(40000).optional(),
    owner: z.string().trim().min(1).max(120).optional(),
    threadUrl: TaskLinkSchema.shape.url.nullable().optional(),
    staleAfterHours: z.number().int().min(1).max(24 * 90).optional(),
    /** Paused tasks only: when the work should start again. */
    resumeAt: TimeSchema.nullable().optional(),
    by: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type UpdateTaskInput = z.infer<typeof UpdateTaskInputSchema>;

export const ListTasksInputSchema = z.object({
  status: TaskStatusSchema.optional(),
  /** True: only tasks in progress or paused. False: only stopped or completed. */
  open: z.boolean().optional(),
  /** True: only open tasks that need a look. */
  stale: z.boolean().optional(),
  owner: z.string().min(1).max(120).optional(),
  /** Only tasks whose last update is before this time. */
  updatedBefore: TimeSchema.optional(),
  search: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(500).default(100),
});
export type ListTasksInput = z.infer<typeof ListTasksInputSchema>;

export interface TaskPhase {
  key: string;
  title: string;
  description: string;
  status: TaskPhaseStatus;
  result: string | null;
  links: TaskLink[];
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * Why an open task needs a look.
 * - quiet: in progress, with no update for staleAfterHours.
 * - resume_due: paused, and resumeAt has passed.
 * - paused_long: paused for a week with no resumeAt.
 */
export interface TaskStale {
  reason: "quiet" | "resume_due" | "paused_long";
  since: string;
}

export interface Task {
  id: string;
  key: string;
  title: string;
  goal: string;
  bodyMd: string | null;
  status: TaskStatus;
  /** Why it is paused or stopped. */
  statusNote: string | null;
  owner: string;
  threadUrl: string | null;
  links: TaskLink[];
  phases: TaskPhase[];
  phasesDone: number;
  phasesTotal: number;
  /** The active phase, else the next pending one. Null when every phase is done. */
  currentPhase: string | null;
  staleAfterHours: number;
  resumeAt: string | null;
  stale: TaskStale | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

/** One entry in a task's history: everything one call changed. */
export interface TaskEntry {
  id: string;
  /** What changed, one plain line each. */
  changes: string[];
  note: string | null;
  by: string | null;
  createdAt: string;
}

export interface TaskDetail extends Task {
  /** Newest first. */
  history: TaskEntry[];
}

/** The `by` value the web app sends for the person's own actions. */
export const TASK_PERSON = "person";

/** The one rule for forgotten work. The server and the web app both use it. */
export function taskStale(
  task: Pick<Task, "status" | "updatedAt" | "staleAfterHours" | "resumeAt">,
  now = Date.now(),
): TaskStale | null {
  const updated = Date.parse(task.updatedAt);
  if (task.status === "in_progress") {
    const at = updated + task.staleAfterHours * 3_600_000;
    return now >= at ? { reason: "quiet", since: new Date(at).toISOString() } : null;
  }
  if (task.status === "paused") {
    if (task.resumeAt) return now >= Date.parse(task.resumeAt) ? { reason: "resume_due", since: task.resumeAt } : null;
    const at = updated + PAUSED_STALE_DAYS * 86_400_000;
    return now >= at ? { reason: "paused_long", since: new Date(at).toISOString() } : null;
  }
  return null;
}
