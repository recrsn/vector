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
  unit: z.string().trim().max(16).nullable().optional().describe("The unit of the signal's number, such as %, ms or req/s. Null clears it."),
  limit: z.number().finite().nullable().optional().describe("The number that must not be crossed, in the unit, such as 0.5. Charts draw it. Null clears it."),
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
  checkAt: z
    .string()
    .datetime({ offset: true })
    .nullable()
    .optional()
    .describe("When the scout must look at this watch again, such as after a 24-hour soak. Vector wakes the scout then, even with no interval trigger. Null clears it."),
  checkInMinutes: z.number().int().min(1).optional().describe("The same as checkAt, counted in minutes from now."),
  checkReason: z.string().trim().min(1).max(500).optional().describe("What to look at then, such as Confirm the flag can be removed."),
  signals: z.array(ScoutSignalInputSchema).optional(),
});
export type ScoutWatchInput = z.infer<typeof ScoutWatchInputSchema>;

export const ScoutCheckInputSchema = z.object({
  signalId: z.string().min(1),
  status: ScoutCheckStatusSchema,
  value: z.string().max(2000).optional().describe("The reading, such as 0.21%."),
  number: z.number().finite().optional().describe("The reading as one number in the signal's unit, such as 0.21. Charts use it."),
  note: z.string().max(4000).optional(),
});
export type ScoutCheckInput = z.infer<typeof ScoutCheckInputSchema>;

/**
 * What a scout logs for its history, so the notebook keeps only the current
 * status: a finding (note), a repair to its own recipes or scripts (fix), or a
 * change to its own instructions (change).
 */
export const SCOUT_EVENT_KINDS = ["note", "fix", "change"] as const;
export type ScoutEventKind = (typeof SCOUT_EVENT_KINDS)[number];

export const ScoutEventInputSchema = z.object({
  kind: z.enum(SCOUT_EVENT_KINDS).default("note"),
  title: z.string().trim().min(1).max(240),
  bodyMd: z.string().max(8000).optional(),
});
export type ScoutEventInput = z.input<typeof ScoutEventInputSchema>;

export interface ScoutEvent {
  id: string;
  scoutId: string;
  runId: string | null;
  kind: ScoutEventKind;
  title: string;
  bodyMd: string;
  createdAt: string;
}

/** An alert the scout raised that is still open, for its next run. */
export interface ScoutOpenAlert {
  itemId: string;
  dedupeKey: string | null;
  title: string;
  summary: string;
  severity: string;
  status: string;
  updatedAt: string;
}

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
  /** The reading as a number in the signal's unit, when it is one. */
  num: number | null;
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
  /** The unit of the signal's number, such as %. */
  unit: string | null;
  /** The number that must not be crossed, in that unit. */
  limit: number | null;
  status: ScoutSignalStatus;
  lastValue: string | null;
  /** The number of the latest check that sent one. */
  lastNum: number | null;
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
  /** When the scout must look again, and why. */
  checkAt: string | null;
  checkReason: string | null;
  /** The start of the last successful analyst run that was woken for this watch. Wakes up to it are handled. */
  wakeHandledAt: string | null;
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
  /** The scout's firing and acknowledged alerts. */
  alerts: ScoutOpenAlert[];
  /** The scout's latest events, newest first. */
  events: ScoutEvent[];
}

export interface ScoutWake {
  at: string;
  reason: string;
  /** True when the time has come. */
  due: boolean;
}

/**
 * The next time Vector wakes the scout for a watch: its checkAt, or the end
 * of its window while it is watching. A wake at or before wakeHandledAt was
 * already seen by an analyst run, so it does not wake the scout again.
 */
export function nextWake(
  w: Pick<ScoutWatch, "status" | "checkAt" | "checkReason" | "closesAt" | "wakeHandledAt">,
  now = new Date(),
): ScoutWake | null {
  if (w.status !== "pending" && w.status !== "watching") return null;
  const handled = w.wakeHandledAt ? Date.parse(w.wakeHandledAt) : Number.NEGATIVE_INFINITY;
  const wakes: { at: string; reason: string }[] = [];
  if (w.checkAt) wakes.push({ at: w.checkAt, reason: w.checkReason ?? "A check was scheduled." });
  if (w.status === "watching" && w.closesAt) wakes.push({ at: w.closesAt, reason: "The window closes: give the verdict." });
  const next = wakes.filter((x) => Date.parse(x.at) > handled).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  return next ? { ...next, due: Date.parse(next.at) <= now.getTime() } : null;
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
