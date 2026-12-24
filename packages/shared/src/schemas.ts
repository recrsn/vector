import { z } from "zod";

export const ItemKindSchema = z.enum(["decision", "alert", "update"]);
export type ItemKind = z.infer<typeof ItemKindSchema>;

export const SeveritySchema = z.enum(["P0", "P1", "P2", "info"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const DecisionStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "answered",
  "held",
  "withdrawn",
]);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const AlertStatusSchema = z.enum([
  "firing",
  "acknowledged",
  "resolved",
  "silenced",
]);
export type AlertStatus = z.infer<typeof AlertStatusSchema>;

export const UpdateStatusSchema = z.enum(["open", "archived"]);
export type UpdateStatus = z.infer<typeof UpdateStatusSchema>;

export const ItemStatusSchema = z.union([
  DecisionStatusSchema,
  AlertStatusSchema,
  UpdateStatusSchema,
]);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const ItemLinkSchema = z.object({
  label: z.string().min(1).max(120),
  url: z.string().min(1).max(2048),
});
export type ItemLink = z.infer<typeof ItemLinkSchema>;

export const DecisionOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  /** One or two sentences on what this choice means or costs. */
  description: z.string().min(1).max(400).optional(),
  style: z.enum(["primary", "danger", "neutral"]).optional(),
});
export type DecisionOption = z.infer<typeof DecisionOptionSchema>;

export const MetadataSchema = z.record(z.string(), z.unknown());
export type Metadata = z.infer<typeof MetadataSchema>;

export const RecordDecisionInputSchema = z.object({
  title: z.string().min(1).max(240),
  summary: z.string().min(1).max(2000),
  bodyMd: z.string().max(40000).optional(),
  category: z.string().min(1).max(64).default("general"),
  severity: SeveritySchema.default("P2"),
  source: z.string().min(1).max(120).optional(),
  links: z.array(ItemLinkSchema).max(24).optional(),
  options: z
    .array(DecisionOptionSchema)
    .max(12)
    .refine((opts) => new Set(opts.map((o) => o.id)).size === opts.length, {
      message: "Option ids must be unique",
    })
    .optional(),
  /** The person may pick more than one option. */
  multiSelect: z.boolean().optional(),
  metadata: MetadataSchema.optional(),
  dedupeKey: z.string().min(1).max(240).optional(),
  /** Block up to this many seconds for the person's answer. */
  waitSeconds: z.number().int().min(0).max(55).optional(),
});
export type RecordDecisionInput = z.infer<typeof RecordDecisionInputSchema>;

export const MAX_WAIT_SECONDS = 55;

export const WaitForDecisionInputSchema = z.object({
  itemId: z.string().min(1),
  timeoutSeconds: z.number().int().min(1).max(MAX_WAIT_SECONDS).default(50),
});
export type WaitForDecisionInput = z.infer<typeof WaitForDecisionInputSchema>;

export interface WaitResult {
  item: ItemDetail;
  /** True when the decision is still pending at the deadline. */
  timedOut: boolean;
}

export const RecordAlertInputSchema = z.object({
  title: z.string().min(1).max(240),
  summary: z.string().min(1).max(2000),
  bodyMd: z.string().max(40000).optional(),
  category: z.string().min(1).max(64).default("alert"),
  severity: SeveritySchema.default("P1"),
  state: z.enum(["firing", "resolved"]).default("firing"),
  source: z.string().min(1).max(120).optional(),
  links: z.array(ItemLinkSchema).max(24).optional(),
  metadata: MetadataSchema.optional(),
  dedupeKey: z.string().min(1).max(240),
});
export type RecordAlertInput = z.infer<typeof RecordAlertInputSchema>;

export const RecordUpdateInputSchema = z.object({
  title: z.string().min(1).max(240),
  summary: z.string().min(1).max(2000),
  bodyMd: z.string().max(40000).optional(),
  category: z.string().min(1).max(64).default("update"),
  severity: SeveritySchema.default("info"),
  source: z.string().min(1).max(120).optional(),
  links: z.array(ItemLinkSchema).max(24).optional(),
  metadata: MetadataSchema.optional(),
  dedupeKey: z.string().min(1).max(240).optional(),
});
export type RecordUpdateInput = z.infer<typeof RecordUpdateInputSchema>;

export const ResolutionActionSchema = z.enum([
  "approved",
  "denied",
  "held",
  "answered",
  "acknowledged",
  "resolved",
  "silenced",
  "archived",
]);
export type ResolutionAction = z.infer<typeof ResolutionActionSchema>;

export const ResolveDecisionInputSchema = z.object({
  itemId: z.string().min(1),
  action: z.enum(["approved", "denied", "held", "answered"]),
  /** Chosen option ids, for action "answered". */
  optionIds: z.array(z.string().min(1).max(64)).max(12).optional(),
  /** The person's own answer in free text, for action "answered". */
  answer: z.string().max(4000).optional(),
  note: z.string().max(4000).optional(),
  expectedRevision: z.number().int().positive().optional(),
  metadata: MetadataSchema.optional(),
});
export type ResolveDecisionInput = z.infer<typeof ResolveDecisionInputSchema>;

/** Why a person or agent closed an alert. false_alarm: the alert was wrong; its scout learns from it. */
export const AlertCloseReasonSchema = z.enum(["false_alarm"]);
export type AlertCloseReason = z.infer<typeof AlertCloseReasonSchema>;

export const UpdateItemInputSchema = z.object({
  itemId: z.string().min(1),
  status: ItemStatusSchema.optional(),
  summary: z.string().min(1).max(2000).optional(),
  bodyMd: z.string().max(40000).optional(),
  links: z.array(ItemLinkSchema).max(24).optional(),
  metadata: MetadataSchema.optional(),
  note: z.string().max(2000).optional(),
  /** Alerts only, with status "resolved". */
  reason: AlertCloseReasonSchema.optional(),
});
export type UpdateItemInput = z.infer<typeof UpdateItemInputSchema>;

export const ListItemsInputSchema = z.object({
  kind: ItemKindSchema.optional(),
  category: z.string().min(1).max(64).optional(),
  status: ItemStatusSchema.optional(),
  severity: SeveritySchema.optional(),
  source: z.string().min(1).max(120).optional(),
  search: z.string().max(200).optional(),
  since: z.string().optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
export type ListItemsInput = z.infer<typeof ListItemsInputSchema>;

export const GetItemInputSchema = z
  .object({
    itemId: z.string().min(1).optional(),
    dedupeKey: z.string().min(1).optional(),
  })
  .refine((v) => Boolean(v.itemId || v.dedupeKey), {
    message: "Provide either itemId or dedupeKey",
  });
export type GetItemInput = z.infer<typeof GetItemInputSchema>;

export type ResolvedVia = "ui" | "mcp";

export interface VectorItem {
  id: string;
  kind: ItemKind;
  category: string;
  status: ItemStatus;
  severity: Severity;
  title: string;
  summary: string;
  bodyMd: string | null;
  dedupeKey: string | null;
  occurrenceCount: number;
  revision: number;
  source: string | null;
  links: ItemLink[];
  options: DecisionOption[];
  multiSelect: boolean;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
}

export interface Resolution {
  id: string;
  itemId: string;
  action: ResolutionAction;
  /** Chosen option ids, in the order of the decision's options. */
  optionIds: string[];
  /** The person's own answer in free text. */
  answer: string | null;
  note: string | null;
  /** Why a person or agent closed an alert. Alerts only. */
  reason: AlertCloseReason | null;
  resolvedVia: ResolvedVia;
  metadata: Metadata;
  createdAt: string;
}

export interface ItemEvent {
  id: string;
  itemId: string;
  eventType: string;
  message: string;
  payload: Metadata;
  createdAt: string;
}

/** A field an alert timeline entry changed. */
export type AlertChange = "title" | "summary" | "bodyMd" | "severity" | "links" | "metadata" | "status";

/**
 * One entry in an alert's timeline.
 * - report: the source sent the alert again (record_alert).
 * - edit: an agent changed its data (update_item) without a status change.
 * - status: a person or agent acknowledged, silenced, resolved or reopened it.
 */
export interface AlertTimelineEntry {
  id: string;
  alertId: string;
  kind: "report" | "edit" | "status";
  actor: "source" | ResolvedVia;
  /** The state the source reported. Reports only. */
  state: "firing" | "resolved" | null;
  /** The alert's status after this entry. */
  status: AlertStatus;
  previousStatus: AlertStatus | null;
  severity: Severity;
  /** Data as of this entry. Null on entries migrated from before timelines. */
  title: string | null;
  summary: string | null;
  /** Set only when the details changed in this entry. */
  bodyMd: string | null;
  links: ItemLink[];
  metadata: Metadata;
  changes: AlertChange[];
  note: string | null;
  /** Why a person or agent closed the alert. Status entries only. */
  reason: AlertCloseReason | null;
  /**
   * Reports folded into this entry. A report that brings no new title,
   * summary, details, severity, links or status folds into the entry before
   * it when that entry is also such a report.
   */
  repeats: number;
  createdAt: string;
  /** Time of the last folded report. */
  lastAt: string;
}

export interface ItemDetail extends VectorItem {
  resolutions: Resolution[];
  events: ItemEvent[];
  latestResolution: Resolution | null;
  /** Alerts only, oldest first. */
  timeline?: AlertTimelineEntry[];
}

export interface McpEventRecord {
  cursor: number;
  eventType: McpEventType;
  itemId: string;
  source: string | null;
  category: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export const MCP_EVENT_TYPES = ["decision.created", "decision.resolved", "alert.updated"] as const;
export type McpEventType = (typeof MCP_EVENT_TYPES)[number];

/** MCP Apps views. `item` renders any single item; `list` renders a list result. */
export const MCP_UI_RESOURCES = {
  item: "ui://vector/item",
  list: "ui://vector/list",
} as const;
export type McpUiView = keyof typeof MCP_UI_RESOURCES;

export const MCP_UI_MIME_TYPE = "text/html;profile=mcp-app" as const;

export interface StatsSummary {
  pendingDecisions: number;
  firingAlerts: number;
  openUpdates: number;
  totalResolutions: number;
  categories: string[];
  sources: string[];
  activeMcpSessions: number;
  activeEventSubscribers: number;
  latestCursor: number;
}
