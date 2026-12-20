import { z } from "zod";
import { type AlertTimelineEntry, ItemKindSchema, MetadataSchema, type Severity, SeveritySchema, type VectorItem } from "./schemas.ts";
import type { ScoutEvent, ScoutSignal, ScoutWatch } from "./watches.ts";

/**
 * Scouts: monitoring agents that run on the Claude Agent SDK. Each scout has
 * instructions, a Markdown notebook it keeps current, a JSON state for
 * cursors and baselines, and triggers that start its runs.
 */

export const SCOUT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const ScoutItemChangeSchema = z.enum(["created", "updated", "resolved"]);
export type ScoutItemChange = z.infer<typeof ScoutItemChangeSchema>;

export const ScoutTriggerSchema = z.discriminatedUnion("kind", [
  /** Run every N minutes while the scout is on. */
  z.object({
    kind: z.literal("interval"),
    everyMinutes: z.number().int().min(1),
  }),
  /** Run when a Vector item changes and matches every filter that is set. */
  z.object({
    kind: z.literal("event"),
    changes: z.array(ScoutItemChangeSchema).min(1).default(["created", "updated", "resolved"]),
    itemKinds: z.array(ItemKindSchema).optional(),
    sources: z.array(z.string().min(1).max(120)).optional(),
    categories: z.array(z.string().min(1).max(64)).optional(),
    severities: z.array(SeveritySchema).optional(),
    /** Ignore further matching changes for this long after a run starts. */
    cooldownSeconds: z.number().int().min(0).default(0),
  }),
  /** Run on POST /api/scouts/<id>/trigger with the scout's token. */
  z.object({ kind: z.literal("webhook") }),
]);
export type ScoutTrigger = z.infer<typeof ScoutTriggerSchema>;
/** What started a run: a configured trigger, a person, a checker run that escalated, or a watch's wake. */
/** feedback: a person or agent closed one of the scout's alerts as a false alarm. */
export type ScoutTriggerKind = ScoutTrigger["kind"] | "manual" | "escalation" | "scheduled" | "feedback";

/**
 * A checker run follows saved signal recipes on the cheap checker model and
 * escalates; an analyst run does the whole job on the scout's main model.
 */
export type ScoutRunTier = "checker" | "analyst";

/** A named outbound webhook the scout may post to with send_webhook. */
export const ScoutWebhookTargetSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-_]{0,62}$/, "Use lowercase letters, digits, - and _"),
  url: z.string().url().max(2048),
  /** Signs each body: header x-vector-signature-256 = sha256=<hex HMAC>. */
  secret: z.string().min(8).max(256).optional(),
});
export type ScoutWebhookTarget = z.infer<typeof ScoutWebhookTargetSchema>;

export const ScoutEffortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);

/** MCP servers in Claude Code's format: stdio, sse or http. */
export const ScoutMcpServerSchema = z.union([
  z.object({
    type: z.literal("stdio").optional(),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    type: z.enum(["sse", "http"]),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]);
export type ScoutMcpServer = z.infer<typeof ScoutMcpServerSchema>;

export const DEFAULT_SCOUT_MODEL = "claude-opus-5-5";
/** The model the setup agent suggests for checker runs. */
export const DEFAULT_CHECKER_MODEL = "claude-haiku-5-5";

const scoutConfigShape = {
  name: z
    .string()
    .regex(SCOUT_NAME_PATTERN, "Use lowercase letters, digits and -, up to 63 characters")
    .refine((n) => n !== "new", "The name new is reserved"),
  title: z.string().min(1).max(120),
  description: z.string().max(2000).default(""),
  /** What the scout watches and how it reports, in Markdown. */
  instructions: z.string().min(1),
  model: z.string().min(1).max(120).default(DEFAULT_SCOUT_MODEL),
  /**
   * Set to run routine interval wakes as checker runs on this model. Leave
   * unset to run every wake on the main model.
   */
  checkerModel: z.string().min(1).max(120).optional(),
  effort: ScoutEffortSchema.optional(),
  maxTurns: z.number().int().min(1).optional(),
  maxBudgetUsd: z.number().positive().optional(),
  timeoutMinutes: z.number().int().min(1).optional(),
  /** Working directory. Defaults to the scout's own folder in Vector's state directory. */
  cwd: z.string().min(1).max(1024).optional(),
  mcpServers: z.record(z.string().min(1).max(64), ScoutMcpServerSchema).default({}),
  triggers: z.array(ScoutTriggerSchema).default([]),
  webhooks: z.array(ScoutWebhookTargetSchema).default([]),
  enabled: z.boolean().default(false),
};

export const ScoutInputSchema = z.object(scoutConfigShape);
export type ScoutInput = z.infer<typeof ScoutInputSchema>;

/** A partial update. The name never changes. Null clears optional fields. */
export const ScoutPatchSchema = z
  .object(scoutConfigShape)
  .omit({ name: true })
  .partial()
  .extend({
    checkerModel: z.string().min(1).max(120).nullable().optional(),
    effort: ScoutEffortSchema.nullable().optional(),
    maxTurns: z.number().int().min(1).nullable().optional(),
    maxBudgetUsd: z.number().positive().nullable().optional(),
    timeoutMinutes: z.number().int().min(1).nullable().optional(),
    cwd: z.string().min(1).max(1024).nullable().optional(),
  });
export type ScoutPatch = z.infer<typeof ScoutPatchSchema>;

export const ScoutStatusSchema = z.enum(["idle", "queued", "running"]);
export type ScoutStatus = z.infer<typeof ScoutStatusSchema>;

export const ScoutRunStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
]);
export type ScoutRunStatus = z.infer<typeof ScoutRunStatusSchema>;

export interface Scout {
  id: string;
  name: string;
  title: string;
  description: string;
  instructions: string;
  model: string;
  checkerModel: string | null;
  effort: z.infer<typeof ScoutEffortSchema> | null;
  maxTurns: number | null;
  maxBudgetUsd: number | null;
  timeoutMinutes: number | null;
  cwd: string | null;
  mcpServers: Record<string, ScoutMcpServer>;
  triggers: ScoutTrigger[];
  webhooks: ScoutWebhookTarget[];
  enabled: boolean;
  status: ScoutStatus;
  /** The scout's own JSON state: cursors, baselines, counters. */
  state: Record<string, unknown>;
  notebookMd: string;
  notebookRevision: number;
  /** Secret for the inbound webhook trigger. */
  webhookToken: string;
  lastRunId: string | null;
  lastRunStatus: ScoutRunStatus | null;
  lastRunAt: string | null;
  /** The first line of the last finished run's summary. */
  lastRunSummary: string | null;
  /** Alerts this scout raised that are firing or acknowledged. */
  alerts: ScoutAlerts;
  /** Next interval run. Null without an interval trigger or while off. */
  nextRunAt: string | null;
  /** Watches that are pending or watching. */
  openWatches: number;
  /** The earliest wake of an open watch, due or not. */
  nextWakeAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScoutAlerts {
  firing: number;
  acknowledged: number;
  /** The most urgent of them, and the title of the most recent at that severity. */
  severity: Severity | null;
  title: string | null;
}

export interface ScoutRunTrigger {
  kind: ScoutTriggerKind;
  /** What fired: the item change, the webhook body, or who ran it. */
  detail: Record<string, unknown>;
}

/**
 * What people and agents asked this run to look at: a manual run's reason,
 * plus the reasons of manual runs folded into it while the scout was busy.
 */
export function triggerAsks(trigger: ScoutRunTrigger | undefined): string[] {
  if (!trigger) return [];
  const own = trigger.kind === "manual" && typeof trigger.detail.reason === "string" && trigger.detail.reason.trim() ? [trigger.detail.reason.trim()] : [];
  const also = Array.isArray(trigger.detail.alsoAsked) ? trigger.detail.alsoAsked.filter((a): a is string => typeof a === "string" && !!a.trim()) : [];
  return [...new Set([...own, ...also])];
}

/** One line of a run's activity log. */
export interface ScoutLogEntry {
  at: string;
  type: "text" | "tool" | "error" | "system";
  text: string;
}

export interface ScoutRunOutputs {
  /** Alerts, decisions, updates and notifications the run recorded. */
  itemIds: string[];
  webhooksSent: number;
  notebookRevisions: number[];
}

export interface ScoutRun {
  id: string;
  scoutId: string;
  trigger: ScoutRunTrigger;
  status: ScoutRunStatus;
  /** Set when the run starts. */
  tier: ScoutRunTier | null;
  model: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  numTurns: number | null;
  costUsd: number | null;
  /** The scout's final message. */
  resultText: string | null;
  error: string | null;
  outputs: ScoutRunOutputs;
}

export interface ScoutRunDetail extends ScoutRun {
  log: ScoutLogEntry[];
}

export interface ScoutNotebookRevision {
  scoutId: string;
  revision: number;
  bodyMd: string;
  /** The run that wrote it; null for an edit by a person. */
  runId: string | null;
  note: string | null;
  createdAt: string;
}

/** One thing that happened to a scout. Newest first in a timeline. */
export type ScoutTimelineEvent =
  | { type: "run"; at: string; run: ScoutRun }
  | { type: "notebook"; at: string; revision: number; runId: string | null; note: string | null }
  /** One entry of an alert's timeline: it fired, changed, or was resolved or acknowledged. */
  | { type: "alert"; at: string; item: VectorItem; entry: AlertTimelineEntry }
  | { type: "update" | "decision"; at: string; item: VectorItem }
  /** Something the scout logged: a finding, a repair, or a change to its instructions. */
  | { type: "event"; at: string; event: ScoutEvent };

export interface ScoutDetail extends Scout {
  runs: ScoutRun[];
  timeline: ScoutTimelineEvent[];
  revisions: Omit<ScoutNotebookRevision, "bodyMd">[];
  /** Open watches, then the most recently closed. */
  watches: ScoutWatch[];
  /** Signals the scout checks on every run. */
  standing: ScoutSignal[];
}

/** Every watch and standing signal of a scout, each signal with its recent results. */
/**
 * One day of a scout's history, in the viewer's time zone. The state is the
 * worst thing that happened that day: a problem (an alert fired or a watch
 * regressed), then needed (a decision asked or a run failed), then healthy
 * (it ran), then idle (it did not run). Days before the scout existed are
 * "before".
 */
export type ScoutHistoryState = "problem" | "needed" | "healthy" | "idle";

/** One hour or one day of a scout's history. */
export interface ScoutHistoryCell {
  /** The instant the cell starts. */
  start: string;
  state: ScoutHistoryState;
  runs: number;
  failed: number;
  /** Alert reports in a firing state. */
  alerts: number;
  decisions: number;
  regressed: number;
}

/** Signal statuses counted: standing signals and those on open watches. */
export interface ScoutChecks {
  ok: number;
  breach: number;
  unknown: number;
  /** Not checked yet. */
  fresh: number;
}

export interface ScoutWatchBrief {
  id: string;
  key: string;
  title: string;
  status: "pending" | "watching";
  startedAt: string | null;
  closesAt: string | null;
  checks: ScoutChecks;
}

export interface ScoutPulse {
  scoutId: string;
  /**
   * Only the time the scout existed, oldest first: one cell per hour for a
   * scout less than two days old (up to 24), else one per day (up to 30).
   */
  history: { unit: "hour" | "day"; cells: ScoutHistoryCell[] };
  /** Healthy cells over cells it ran in; null before it ran. */
  healthyPercent: number | null;
  /** Standing signals only. */
  standing: ScoutChecks;
  watches: ScoutWatchBrief[];
}

export interface ScoutsOverview {
  pulses: ScoutPulse[];
  /** Pending decisions and firing alerts the scouts raised, most urgent first. */
  needsYou: VectorItem[];
}

/** One signal's numeric readings for a chart, oldest first. */
export interface ScoutChart {
  signal: ScoutSignal;
  watchKey: string | null;
  points: { at: string; num: number; status: string }[];
}

export interface ScoutWatchesView {
  /** Open watches, then the most recently closed. */
  watches: ScoutWatch[];
  standing: ScoutSignal[];
}

export const ScoutNotifyInputSchema = z.object({
  title: z.string().min(1).max(240),
  summary: z.string().min(1).max(2000),
  bodyMd: z.string().max(40000).optional(),
  severity: SeveritySchema.default("P1"),
  dedupeKey: z.string().min(1).max(240).optional(),
  metadata: MetadataSchema.optional(),
});
export type ScoutNotifyInput = z.infer<typeof ScoutNotifyInputSchema>;

/** Items a scout records carry this source. */
export function scoutSource(name: string): string {
  return `scout:${name}`;
}

/** Who wrote a line in a setup thread. */
/**
 * Who wrote a line in a setup thread. "question" is the agent asking with
 * options; "run" is a test run the agent started.
 */
export const ScoutThreadRoleSchema = z.enum(["person", "agent", "tool", "error", "question", "run"]);
export type ScoutThreadRole = z.infer<typeof ScoutThreadRoleSchema>;

export interface ScoutQuestionOption {
  label: string;
  description?: string;
}

/** Structured parts of a thread line: a question's options or a run's id. */
export interface ScoutThreadMessageData {
  options?: ScoutQuestionOption[];
  multiSelect?: boolean;
  runId?: string;
  /** Why the agent started the run. */
  reason?: string;
}

export interface ScoutThreadMessage {
  seq: number;
  role: ScoutThreadRole;
  text: string;
  data: ScoutThreadMessageData | null;
  createdAt: string;
}

/** What Vector found on this machine, for setup suggestions. */
export interface ScoutSetupContext {
  /** Command-line tools on Vector's PATH, with a short status when known. */
  tools: { name: string; detail: string | null }[];
  /** MCP servers in the person's Claude Code user settings. */
  mcpServers: string[];
  /** Sources that already send items to Vector. */
  sources: string[];
}

/**
 * A conversation with the authoring agent that sets up and refines one
 * scout. A thread can start before its scout exists; the agent creates it.
 */
export interface ScoutThread {
  id: string;
  scoutId: string | null;
  /** The scout's name, when the scout exists. */
  scoutName: string | null;
  status: "idle" | "running";
  costUsd: number;
  createdAt: string;
  updatedAt: string;
  messages: ScoutThreadMessage[];
}

export const ScoutThreadCreateSchema = z.object({ scoutId: z.string().min(1).optional() });
export const ScoutThreadMessageInputSchema = z.object({ message: z.string().trim().min(1) });
