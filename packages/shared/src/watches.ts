import { z } from "zod";
import type { AlertCloseReason, AlertStatus, ResolvedVia } from "./schemas.ts";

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

/** A script recipe's path: a file in recipes/ in the scout's working directory. */
export const RECIPE_SCRIPT_PATH = /^recipes\/[A-Za-z0-9][A-Za-z0-9._-]*\.sh$/;

export const ScriptRecipeSchema = z.object({
  kind: z.literal("script"),
  script: z
    .string()
    .regex(RECIPE_SCRIPT_PATH, "The script is recipes/<name>.sh in the scout's working directory.")
    .describe("recipes/<name>.sh in the scout's working directory. Vector runs it with bash and reads its JSON lines."),
  args: z.array(z.string().max(500)).max(12).default([]).describe("Arguments, such as the project and the service."),
});

export const McpCallSchema = z.object({
  tool: z
    .string()
    .regex(/^mcp__[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+$/, "The tool is its full name, such as mcp__datadog__aggregate_spans.")
    .describe("The full tool name, such as mcp__datadog__aggregate_spans."),
  args: z
    .record(z.string(), z.unknown())
    .describe("The exact arguments. Times may use {{now}}, {{now-1h}} or {{now-7d-1h}} (m, h, d): Vector puts in the ISO time."),
});

export const McpRecipeSchema = z.object({
  kind: z.literal("mcp"),
  calls: z.array(McpCallSchema).min(1).max(4).describe("The calls, in order."),
  read: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("How to get the one result from the call results, such as: the p95 of @duration, in ns, divided by 1e6 (ms)."),
});

/**
 * How to read a signal, precisely enough that nobody searches again: a
 * script that Vector runs itself, or MCP calls that the checker model makes.
 */
export const ScoutRecipeSchema = z.discriminatedUnion("kind", [ScriptRecipeSchema, McpRecipeSchema]);
export type ScoutRecipe = z.infer<typeof ScoutRecipeSchema>;

/**
 * One line a script recipe prints on stdout, as JSON. A script that serves
 * many signals prints one line per signal, each with the signal's key.
 */
export const ScriptResultSchema = z.object({
  key: z.string().optional(),
  status: ScoutCheckStatusSchema.optional(),
  value: z.string().max(2000).optional(),
  number: z.number().finite().optional(),
  note: z.string().max(4000).optional(),
  /** A reason for an analyst run, such as a new deploy to watch. */
  escalate: z.string().max(1000).optional(),
});
export type ScriptResult = z.infer<typeof ScriptResultSchema>;

/** The recipe in one or more plain lines, for prompts and the web app. */
export function recipeText(recipe: ScoutRecipe): string {
  if (recipe.kind === "script") return ["bash", recipe.script, ...recipe.args.map(shellQuote)].join(" ");
  return [...recipe.calls.map((c) => `${c.tool} ${JSON.stringify(c.args)}`), `Read: ${recipe.read}`].join("\n");
}

function shellQuote(arg: string): string {
  return /^[A-Za-z0-9._\/:=@%+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

export const SIGNAL_NAME_RULE =
  "A signal name is a few plain words, such as Checkout EU p99 latency: no colon, no category prefix such as RED duration, at most 80 characters.";

export const ScoutSignalInputSchema = z.object({
  key: z.string().trim().min(1).max(120).optional().describe("Stable id within the watch. Defaults to a slug of the name."),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80, SIGNAL_NAME_RULE)
    .refine((n) => !n.includes(":"), SIGNAL_NAME_RULE)
    .describe("What to watch in plain words, such as Checkout 5xx rate."),
  recipe: ScoutRecipeSchema.nullable().optional().describe("How to read it. Null clears it."),
  request: z
    .string()
    .max(2000)
    .optional()
    .describe("What to check, in words, from someone who cannot write the recipe. The scout writes the recipe."),
  expect: z.string().max(300).optional().describe("The healthy result as a rule only, such as below 0.5%. No readings or dates."),
  unit: z.string().trim().max(16).nullable().optional().describe("The unit of the signal's number, such as %, ms or req/s. Null clears it."),
  limit: z
    .number()
    .finite()
    .nullable()
    .optional()
    .describe("The highest healthy number, in the unit, such as 0.5. Charts draw it. Null clears it."),
  breachAfter: z
    .number()
    .int()
    .min(1)
    .max(12)
    .optional()
    .describe("How many breaches in a row make a breach, such as 2 for 'for 15+ minutes' on a 15-minute interval. Default 1."),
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

/** One of the scout's alerts that a person or agent closed, so the scout can learn from it. */
export interface ScoutClosedAlert {
  itemId: string;
  dedupeKey: string | null;
  title: string;
  severity: string;
  /** The alert's status now: firing again, or still closed. */
  status: AlertStatus;
  closedAs: "resolved" | "silenced";
  closedBy: ResolvedVia;
  reason: AlertCloseReason | null;
  note: string | null;
  closedAt: string;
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
  /** Only the scout writes recipes: it runs them in its own working directory. */
  signal: ScoutSignalInputSchema.omit({ recipe: true }),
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
  /** Null until the scout writes one. */
  recipe: ScoutRecipe | null;
  /** What someone asked for in words, or the old prose recipe. */
  request: string;
  expect: string;
  /** Breaches in a row that make a breach. */
  breachAfter: number;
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
  /** The scout's alerts that people or agents closed lately, newest first. */
  closedAlerts: ScoutClosedAlert[];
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
