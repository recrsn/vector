import { z } from "zod";

/**
 * Watches, signals and memories: what a scout tracks beyond its standing job.
 *
 * A watch is one subject to verify, such as a pull request in a deploy. Its
 * key is the subject's canonical name, such as `pr:org/repo#812`, so every
 * agent that names the same subject reaches the same watch. Keys are
 * lowercase, as GitHub owner and repo names ignore case. A watch is
 * pending until its window starts (the deploy is seen), then watching until
 * the scout gives a verdict.
 *
 * A signal is one check with a recipe (`how`) and the healthy result
 * (`expect`). Signals without a watch are standing signals the scout checks
 * on every run. Each check result is kept as an observation.
 *
 * Memories are keyed notes the scout keeps between runs: recipes, cursors
 * and lessons.
 */

export const SCOUT_WATCH_OPEN = ["pending", "watching"] as const;
export const SCOUT_WATCH_VERDICTS = ["verified", "regressed", "inconclusive", "expired", "cancelled"] as const;
export const ScoutWatchStatusSchema = z.enum([...SCOUT_WATCH_OPEN, ...SCOUT_WATCH_VERDICTS]);
export type ScoutWatchStatus = z.infer<typeof ScoutWatchStatusSchema>;
export const ScoutWatchVerdictSchema = z.enum(SCOUT_WATCH_VERDICTS);
export type ScoutWatchVerdict = z.infer<typeof ScoutWatchVerdictSchema>;

/** A signal is new until its first check; retired signals are no longer checked. */
export const ScoutSignalStatusSchema = z.enum(["new", "ok", "breach", "unknown", "retired"]);
export type ScoutSignalStatus = z.infer<typeof ScoutSignalStatusSchema>;
export const ScoutCheckStatusSchema = z.enum(["ok", "breach", "unknown"]);
export type ScoutCheckStatus = z.infer<typeof ScoutCheckStatusSchema>;

/** Who asked for a watch or a signal. */
export interface ScoutRequester {
  kind: "run" | "setup" | "agent" | "person";
  /** The agent or person's own name for itself, when it gave one. */
  name?: string;
  runId?: string;
}

export const DEFAULT_WATCH_WINDOW_MINUTES = 120;

const key = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(240)
  .describe("Canonical subject name, such as pr:org/repo#812 or deploy:prod/2026-12-19T10:00Z.");

export const ScoutSignalInputSchema = z.object({
  key: z.string().trim().min(1).max(120).optional().describe("Stable id within the watch. Defaults to a slug of the name."),
  name: z.string().trim().min(1).max(240).describe("What to watch, such as Checkout 5xx rate."),
  how: z.string().max(8000).optional().describe("The recipe: the MCP tool and arguments, command, query or URL that reads it."),
  expect: z.string().max(2000).optional().describe("The healthy result, such as below 0.5% over 15 minutes."),
});
export type ScoutSignalInput = z.infer<typeof ScoutSignalInputSchema>;

export const ScoutWatchInputSchema = z.object({
  key,
  title: z.string().trim().min(1).max(240).optional(),
  url: z.string().url().max(2048).optional(),
  detailsMd: z.string().max(40000).optional().describe("What changed and why it needs watching."),
  windowMinutes: z.number().int().min(1).optional().describe(`How long to watch once started. Default ${DEFAULT_WATCH_WINDOW_MINUTES}.`),
  /** Start the window now. A pending watch starts; a watching one keeps its window. */
  start: z.boolean().optional(),
  signals: z.array(ScoutSignalInputSchema).optional(),
});
export type ScoutWatchInput = z.infer<typeof ScoutWatchInputSchema>;

export const ScoutCheckInputSchema = z.object({
  signalId: z.string().min(1),
  status: ScoutCheckStatusSchema,
  value: z.string().max(2000).optional().describe("The reading, such as 0.21%."),
  note: z.string().max(4000).optional(),
});
export type ScoutCheckInput = z.infer<typeof ScoutCheckInputSchema>;

export const ScoutCloseWatchInputSchema = z.object({
  watch: z.string().min(1).describe("Watch id or key."),
  verdict: ScoutWatchVerdictSchema,
  summaryMd: z.string().min(1).max(40000).describe("Why: the readings that decided it."),
});
export type ScoutCloseWatchInput = z.infer<typeof ScoutCloseWatchInputSchema>;

export const ScoutMemoryInputSchema = z.object({
  key: z.string().trim().min(1).max(120).describe("Stable name, such as deploy-recipe or deploy-cursor."),
  scope: z.string().trim().min(1).max(240).optional().describe("What it is about: scout (default), a service, or a subject key."),
  body: z.string().min(1).max(20000),
});
export type ScoutMemoryInput = z.infer<typeof ScoutMemoryInputSchema>;

/** A request from another agent or a person to track a signal for a subject. */
export const ScoutTrackSignalInputSchema = z.object({
  watch: ScoutWatchInputSchema.omit({ start: true, signals: true }),
  signal: ScoutSignalInputSchema,
  requestedBy: z.string().trim().min(1).max(120).describe("Who asks, such as release-bot or the PR author's agent."),
  /** Start a run now so the scout reads the request without waiting for its next wake. */
  wake: z.boolean().optional(),
});
export type ScoutTrackSignalInput = z.infer<typeof ScoutTrackSignalInputSchema>;

export interface ScoutObservation {
  at: string;
  status: ScoutCheckStatus;
  value: string | null;
  note: string | null;
  runId: string | null;
}

export interface ScoutSignal {
  id: string;
  scoutId: string;
  /** Null for a standing signal. */
  watchId: string | null;
  key: string;
  name: string;
  how: string;
  expect: string;
  status: ScoutSignalStatus;
  lastValue: string | null;
  lastNote: string | null;
  lastCheckedAt: string | null;
  requestedBy: ScoutRequester;
  createdAt: string;
  updatedAt: string;
  /** The latest results, newest first, when asked for. */
  observations?: ScoutObservation[];
}

export interface ScoutWatch {
  id: string;
  scoutId: string;
  key: string;
  title: string;
  url: string | null;
  detailsMd: string;
  status: ScoutWatchStatus;
  windowMinutes: number;
  startedAt: string | null;
  closesAt: string | null;
  closedAt: string | null;
  verdictMd: string | null;
  createdBy: ScoutRequester;
  createdAt: string;
  updatedAt: string;
  signals: ScoutSignal[];
}

export interface ScoutMemory {
  key: string;
  scope: string;
  body: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** What a run starts with beyond its notebook and state. */
export interface ScoutRunMemory {
  /** Open watches with their signals. */
  watches: ScoutWatch[];
  /** Standing signals, checked on every run. */
  standing: ScoutSignal[];
  memories: ScoutMemory[];
}

/** A lowercase slug for a signal key. */
export function signalKey(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120) || "signal"
  );
}
