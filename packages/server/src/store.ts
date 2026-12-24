import type {
  AlertChange,
  AlertCloseReason,
  AlertStatus,
  AlertTimelineEntry,
  DecisionOption,
  GetItemInput,
  ItemDetail,
  ItemEvent,
  ItemLink,
  ItemStatus,
  ListItemsInput,
  McpEventRecord,
  McpEventType,
  Metadata,
  RecordAlertInput,
  RecordDecisionInput,
  RecordUpdateInput,
  Resolution,
  ScoutClosedAlert,
  ResolvedVia,
  ResolveDecisionInput,
  Severity,
  StatsSummary,
  UpdateItemInput,
  VectorItem,
  WaitResult,
} from "@vector/shared";
import type { Kysely } from "kysely";
import type {
  AlertRow,
  AlertTimelineRow,
  Database,
  DecisionRow,
  ItemEventRow,
  ItemRow,
  UpdateRow,
  McpEventRow,
  McpSubscriptionRow,
  ResolutionRow,
} from "./db/types.ts";

export class VectorError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = "VectorError";
  }
}

export interface StoreChangeEvent {
  type: "item.created" | "item.updated" | "item.resolved";
  item: VectorItem;
  mcpEvent?: McpEventRecord;
  /** A resolved alert started firing again. */
  reopened?: boolean;
  /** Why a person or agent closed the alert, such as false_alarm. */
  reason?: AlertCloseReason;
}

export type StoreListener = (event: StoreChangeEvent) => void;

export interface SubscriptionFilter {
  itemId?: string;
  source?: string;
  category?: string;
  action?: string;
  severity?: string;
}

export interface McpSubscription {
  id: string;
  eventType: McpEventType;
  deliveryMode: "push" | "poll" | "webhook";
  filter: SubscriptionFilter;
  webhookUrl: string | null;
  webhookSecret: string | null;
  sessionId: string | null;
  lastCursor: number;
  createdAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Labels of the chosen options; ids that no longer exist are skipped. */
function labelsFor(options: DecisionOption[], optionIds: string[]): string[] {
  return optionIds.flatMap((id) => options.find((o) => o.id === id)?.label ?? []);
}

function mapItem(row: ItemRow): VectorItem {
  return {
    id: row.id,
    kind: row.kind,
    category: row.category,
    status: row.status as ItemStatus,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    bodyMd: row.body_md,
    dedupeKey: row.dedupe_key,
    occurrenceCount: row.occurrence_count,
    revision: row.revision,
    source: row.source,
    links: safeParseJson<ItemLink[]>(row.links_json, []),
    options: safeParseJson<DecisionOption[]>(row.options_json, []),
    multiSelect: row.multi_select === 1,
    metadata: safeParseJson<Metadata>(row.metadata_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeenAt: row.last_seen_at,
  };
}

function fromDecision(row: DecisionRow): VectorItem {
  return mapItem({ ...row, kind: "decision" });
}

function fromAlert(row: AlertRow): VectorItem {
  return mapItem({ ...row, kind: "alert", options_json: "[]", multi_select: 0 });
}

function fromUpdate(row: UpdateRow): VectorItem {
  return mapItem({ ...row, kind: "update", options_json: "[]", multi_select: 0 });
}

function mapTimelineEntry(row: AlertTimelineRow): AlertTimelineEntry {
  return {
    id: row.id,
    alertId: row.alert_id,
    kind: row.kind,
    actor: row.actor,
    state: row.state,
    status: row.status as AlertStatus,
    previousStatus: (row.previous_status as AlertStatus | null) ?? null,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    bodyMd: row.body_md,
    links: safeParseJson<ItemLink[]>(row.links_json, []),
    metadata: safeParseJson<Metadata>(row.metadata_json, {}),
    changes: safeParseJson<AlertChange[]>(row.changes_json, []),
    note: row.note,
    reason: (row.reason as AlertCloseReason | null) ?? null,
    repeats: row.repeats,
    createdAt: row.created_at,
    lastAt: row.last_at,
  };
}

/** A report with nothing a person would see as new. Metadata is not shown. */
function plainReport(kind: AlertTimelineEntry["kind"], previousStatus: string | null, changes: AlertChange[]): boolean {
  return kind === "report" && previousStatus !== null && changes.every((c) => c === "metadata");
}

const ALERT_STATUSES: AlertStatus[] = ["firing", "acknowledged", "silenced", "resolved"];

function mapResolution(row: ResolutionRow): Resolution {
  return {
    id: row.id,
    itemId: row.item_id,
    action: row.action as Resolution["action"],
    optionIds: safeParseJson<string[]>(row.option_ids_json, []),
    answer: row.answer,
    note: row.note,
    reason: (row.reason as AlertCloseReason | null) ?? null,
    resolvedVia: row.resolved_via,
    metadata: safeParseJson<Metadata>(row.metadata_json, {}),
    createdAt: row.created_at,
  };
}

function mapItemEvent(row: ItemEventRow): ItemEvent {
  return {
    id: row.id,
    itemId: row.item_id,
    eventType: row.event_type,
    message: row.message,
    payload: safeParseJson<Metadata>(row.payload_json, {}),
    createdAt: row.created_at,
  };
}

function mapMcpEvent(row: McpEventRow): McpEventRecord {
  return {
    cursor: row.cursor,
    eventType: row.event_type,
    itemId: row.item_id,
    source: row.source,
    category: row.category,
    payload: safeParseJson<Record<string, unknown>>(row.payload_json, {}),
    createdAt: row.created_at,
  };
}

function mapSubscription(row: McpSubscriptionRow): McpSubscription {
  return {
    id: row.id,
    eventType: row.event_type,
    deliveryMode: row.delivery_mode,
    filter: safeParseJson<SubscriptionFilter>(row.filter_json, {}),
    webhookUrl: row.webhook_url,
    webhookSecret: row.webhook_secret,
    sessionId: row.session_id,
    lastCursor: row.last_cursor,
    createdAt: row.created_at,
  };
}

export function matchesEventFilter(
  event: McpEventRecord,
  filter: SubscriptionFilter,
): boolean {
  if (filter.itemId && event.itemId !== filter.itemId) return false;
  if (filter.source && event.source !== filter.source) return false;
  if (filter.category && event.category !== filter.category) return false;
  if (filter.action && event.payload.action !== filter.action) return false;
  if (filter.severity && event.payload.severity !== filter.severity) return false;
  return true;
}

/** Payload of an alert.updated event. previousStatus is null for a new alert. */
function alertEventPayload(
  item: VectorItem,
  previousStatus: AlertStatus | null,
  previousSeverity: Severity | null,
  at: string,
): Record<string, unknown> {
  return {
    itemId: item.id,
    dedupeKey: item.dedupeKey,
    title: item.title,
    summary: item.summary,
    status: item.status,
    previousStatus,
    severity: item.severity,
    previousSeverity,
    category: item.category,
    source: item.source,
    links: item.links,
    metadata: item.metadata,
    updatedAt: at,
  };
}

export class VectorStore {
  private readonly listeners = new Set<StoreListener>();

  constructor(private readonly db: Kysely<Database>) {}

  onChange(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Resolve as soon as a decision leaves "pending" (answered, held or
   * withdrawn), or when the timeout or abort signal fires first.
   */
  async waitForDecision(
    itemId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WaitResult> {
    // Subscribe before the first read, so an answer that lands during the
    // read is not missed.
    let finish: (answered: boolean) => void = () => {};
    const settled = new Promise<boolean>((resolve) => {
      const unsubscribe = this.onChange((change) => {
        if (change.item.id === itemId && change.item.status !== "pending") finish(true);
      });
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      finish = (answered) => {
        clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener("abort", onAbort);
        resolve(answered);
      };
    });

    const current = await this.getItem({ itemId });
    if (!current || current.kind !== "decision") {
      finish(false);
      if (!current) throw new VectorError(`Item not found: ${itemId}`, "NOT_FOUND", 404);
      throw new VectorError(`Item ${itemId} is not a decision`, "NOT_A_DECISION", 400);
    }
    if (current.status !== "pending") {
      finish(true);
      return { item: current, timedOut: false };
    }

    const answered = await settled;
    const latest = await this.getItem({ itemId });
    if (!latest) throw new VectorError(`Item not found: ${itemId}`, "NOT_FOUND", 404);
    return { item: latest, timedOut: !answered && latest.status === "pending" };
  }

  private emit(event: StoreChangeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so persistence never fails
      }
    }
  }

  private async findActiveDecision(dedupeKey: string): Promise<DecisionRow | undefined> {
    return this.db
      .selectFrom("decisions")
      .selectAll()
      .where("dedupe_key", "=", dedupeKey)
      .where("status", "in", ["pending", "held"])
      .orderBy("updated_at", "desc")
      .executeTakeFirst();
  }

  private async findOpenUpdate(dedupeKey: string): Promise<UpdateRow | undefined> {
    return this.db
      .selectFrom("updates")
      .selectAll()
      .where("dedupe_key", "=", dedupeKey)
      .where("status", "=", "open")
      .orderBy("updated_at", "desc")
      .executeTakeFirst();
  }

  /**
   * Add one timeline entry that records the alert as it is now. A plain
   * repeat report folds into the entry before it when that is one too.
   */
  private async appendTimeline(
    row: AlertRow,
    entry: {
      kind: AlertTimelineEntry["kind"];
      actor: AlertTimelineEntry["actor"];
      state: AlertTimelineEntry["state"];
      previousStatus: AlertStatus | null;
      changes: AlertChange[];
      note: string | null;
      reason?: AlertCloseReason | null;
      at: string;
    },
  ): Promise<void> {
    if (plainReport(entry.kind, entry.previousStatus, entry.changes)) {
      const last = await this.db
        .selectFrom("alert_timeline_entries")
        .selectAll()
        .where("alert_id", "=", row.id)
        .orderBy("seq", "desc")
        .limit(1)
        .executeTakeFirst();
      if (
        last &&
        last.state === entry.state &&
        plainReport(last.kind, last.previous_status, safeParseJson<AlertChange[]>(last.changes_json, []))
      ) {
        await this.db
          .updateTable("alert_timeline_entries")
          .set({ repeats: last.repeats + 1, last_at: entry.at, metadata_json: row.metadata_json })
          .where("seq", "=", last.seq)
          .execute();
        return;
      }
    }
    await this.db
      .insertInto("alert_timeline_entries")
      .values({
        id: makeId("ate"),
        alert_id: row.id,
        kind: entry.kind,
        actor: entry.actor,
        state: entry.state,
        status: row.status,
        previous_status: entry.previousStatus,
        severity: row.severity,
        title: row.title,
        summary: row.summary,
        body_md: entry.changes.includes("bodyMd") || entry.previousStatus === null ? row.body_md : null,
        links_json: row.links_json,
        metadata_json: row.metadata_json,
        changes_json: JSON.stringify(entry.changes),
        note: entry.note,
        reason: entry.reason ?? null,
        created_at: entry.at,
        last_at: entry.at,
      })
      .execute();
  }

  private async appendItemEvent(
    itemId: string,
    eventType: string,
    message: string,
    payload: Metadata = {},
  ): Promise<void> {
    await this.db
      .insertInto("item_events")
      .values({
        id: makeId("evt"),
        item_id: itemId,
        event_type: eventType,
        message,
        payload_json: JSON.stringify(payload),
        created_at: nowIso(),
      })
      .execute();
  }

  private async appendMcpEvent(
    eventType: McpEventType,
    item: VectorItem,
    payload: Record<string, unknown>,
  ): Promise<McpEventRecord> {
    const inserted = await this.db
      .insertInto("mcp_events")
      .values({
        event_type: eventType,
        item_id: item.id,
        source: item.source,
        category: item.category,
        payload_json: JSON.stringify(payload),
        created_at: nowIso(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    return mapMcpEvent(inserted);
  }

  async recordDecision(
    input: RecordDecisionInput,
  ): Promise<{ item: VectorItem; deduplicated: boolean }> {
    const ts = nowIso();
    const existing = input.dedupeKey
      ? await this.findActiveDecision(input.dedupeKey)
      : undefined;

    if (existing) {
      const mergedMetadata = {
        ...safeParseJson<Metadata>(existing.metadata_json, {}),
        ...(input.metadata ?? {}),
      };
      const updated = await this.db
        .updateTable("decisions")
        .set({
          title: input.title,
          summary: input.summary,
          body_md: input.bodyMd ?? existing.body_md,
          category: input.category,
          severity: input.severity,
          source: input.source ?? existing.source,
          links_json: input.links
            ? JSON.stringify(input.links)
            : existing.links_json,
          options_json: input.options
            ? JSON.stringify(input.options)
            : existing.options_json,
          multi_select:
            input.multiSelect === undefined
              ? existing.multi_select
              : input.multiSelect
                ? 1
                : 0,
          metadata_json: JSON.stringify(mergedMetadata),
          occurrence_count: existing.occurrence_count + 1,
          revision: existing.revision + 1,
          updated_at: ts,
          last_seen_at: ts,
        })
        .where("id", "=", existing.id)
        .returningAll()
        .executeTakeFirstOrThrow();

      await this.appendItemEvent(
        existing.id,
        "decision.updated",
        `Decision updated (revision ${updated.revision}, occurrence #${updated.occurrence_count})`,
        { revision: updated.revision },
      );

      const item = fromDecision(updated);
      this.emit({ type: "item.updated", item });
      return { item, deduplicated: true };
    }

    const id = makeId("dec");
    const inserted = await this.db
      .insertInto("decisions")
      .values({
        id,
        category: input.category,
        status: "pending",
        severity: input.severity,
        title: input.title,
        summary: input.summary,
        body_md: input.bodyMd ?? null,
        dedupe_key: input.dedupeKey ?? null,
        occurrence_count: 1,
        revision: 1,
        source: input.source ?? null,
        links_json: JSON.stringify(input.links ?? []),
        options_json: JSON.stringify(input.options ?? []),
        multi_select: input.multiSelect ? 1 : 0,
        metadata_json: JSON.stringify(input.metadata ?? {}),
        created_at: ts,
        updated_at: ts,
        last_seen_at: ts,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.appendItemEvent(
      id,
      "decision.created",
      `Decision recorded (${input.category}, ${input.severity})`,
      { category: input.category, severity: input.severity },
    );

    const item = fromDecision(inserted);
    const mcpEvent = await this.appendMcpEvent("decision.created", item, {
      itemId: item.id,
      dedupeKey: item.dedupeKey,
      title: item.title,
      summary: item.summary,
      status: item.status,
      severity: item.severity,
      category: item.category,
      source: item.source,
      options: item.options,
      multiSelect: item.multiSelect,
      links: item.links,
      metadata: item.metadata,
      revision: item.revision,
      createdAt: item.createdAt,
    });
    this.emit({ type: "item.created", item, mcpEvent });
    return { item, deduplicated: false };
  }

  /**
   * One alert per dedupe key. A repeat report updates it and adds a timeline
   * entry; a firing report reopens a resolved alert.
   */
  async recordAlert(
    input: RecordAlertInput,
  ): Promise<{ item: VectorItem; deduplicated: boolean; reopened: boolean }> {
    const ts = nowIso();
    const existing = await this.db
      .selectFrom("alerts")
      .selectAll()
      .where("dedupe_key", "=", input.dedupeKey)
      .executeTakeFirst();

    if (!existing) {
      const inserted = await this.db
        .insertInto("alerts")
        .values({
          id: makeId("alt"),
          category: input.category,
          status: input.state,
          severity: input.severity,
          title: input.title,
          summary: input.summary,
          body_md: input.bodyMd ?? null,
          dedupe_key: input.dedupeKey,
          occurrence_count: 1,
          revision: 1,
          source: input.source ?? null,
          links_json: JSON.stringify(input.links ?? []),
          metadata_json: JSON.stringify(input.metadata ?? {}),
          created_at: ts,
          updated_at: ts,
          last_seen_at: ts,
          fired_at: ts,
          resolved_at: input.state === "resolved" ? ts : null,
        })
        .onConflict((oc) => oc.column("dedupe_key").doNothing())
        .returningAll()
        .executeTakeFirst();
      // Another call created this alert first: report into it instead.
      if (!inserted) return this.recordAlert(input);

      await this.appendTimeline(inserted, {
        kind: "report",
        actor: "source",
        state: input.state,
        previousStatus: null,
        changes: [],
        note: null,
        at: ts,
      });

      const item = fromAlert(inserted);
      const mcpEvent = await this.appendMcpEvent(
        "alert.updated",
        item,
        alertEventPayload(item, null, null, ts),
      );
      this.emit({ type: "item.created", item, mcpEvent });
      return { item, deduplicated: false, reopened: false };
    }

    const previous = existing.status as AlertStatus;
    const reopened = input.state === "firing" && previous === "resolved";
    const nextStatus: AlertStatus =
      input.state === "resolved" ? "resolved" : reopened ? "firing" : previous;
    const body = input.bodyMd ?? existing.body_md;
    const links = input.links ? JSON.stringify(input.links) : existing.links_json;
    const metadata = JSON.stringify({
      ...safeParseJson<Metadata>(existing.metadata_json, {}),
      ...(input.metadata ?? {}),
    });

    const changes: AlertChange[] = [];
    if (input.title !== existing.title) changes.push("title");
    if (input.summary !== existing.summary) changes.push("summary");
    if (body !== existing.body_md) changes.push("bodyMd");
    if (input.severity !== existing.severity) changes.push("severity");
    if (links !== existing.links_json) changes.push("links");
    if (metadata !== existing.metadata_json) changes.push("metadata");
    if (nextStatus !== previous) changes.push("status");

    const updated = await this.db
      .updateTable("alerts")
      .set({
        title: input.title,
        summary: input.summary,
        body_md: body,
        category: input.category,
        severity: input.severity,
        status: nextStatus,
        source: input.source ?? existing.source,
        links_json: links,
        metadata_json: metadata,
        occurrence_count: existing.occurrence_count + 1,
        revision: existing.revision + 1,
        updated_at: ts,
        last_seen_at: ts,
        fired_at: reopened ? ts : existing.fired_at,
        resolved_at:
          nextStatus === "resolved" ? (previous === "resolved" ? existing.resolved_at : ts) : null,
      })
      .where("id", "=", existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.appendTimeline(updated, {
      kind: "report",
      actor: "source",
      state: input.state,
      previousStatus: previous,
      changes,
      note: null,
      at: ts,
    });

    const item = fromAlert(updated);
    let mcpEvent: McpEventRecord | undefined;
    // Only status and severity changes wake subscribers; a repeat report
    // with the same status and severity stays quiet.
    if (nextStatus !== previous || input.severity !== existing.severity) {
      mcpEvent = await this.appendMcpEvent(
        "alert.updated",
        item,
        alertEventPayload(item, previous, existing.severity as Severity, ts),
      );
    }
    this.emit({ type: "item.updated", item, mcpEvent, reopened });
    return { item, deduplicated: true, reopened };
  }

  async recordUpdate(
    input: RecordUpdateInput,
  ): Promise<{ item: VectorItem; deduplicated: boolean }> {
    const ts = nowIso();
    const existing = input.dedupeKey
      ? await this.findOpenUpdate(input.dedupeKey)
      : undefined;

    if (existing) {
      const mergedMetadata = {
        ...safeParseJson<Metadata>(existing.metadata_json, {}),
        ...(input.metadata ?? {}),
      };
      const updated = await this.db
        .updateTable("updates")
        .set({
          title: input.title,
          summary: input.summary,
          body_md: input.bodyMd ?? existing.body_md,
          category: input.category,
          severity: input.severity,
          source: input.source ?? existing.source,
          links_json: input.links
            ? JSON.stringify(input.links)
            : existing.links_json,
          metadata_json: JSON.stringify(mergedMetadata),
          occurrence_count: existing.occurrence_count + 1,
          revision: existing.revision + 1,
          updated_at: ts,
          last_seen_at: ts,
        })
        .where("id", "=", existing.id)
        .returningAll()
        .executeTakeFirstOrThrow();

      await this.appendItemEvent(
        existing.id,
        "update.recurred",
        `Update refreshed (occurrence #${updated.occurrence_count})`,
      );

      const item = fromUpdate(updated);
      this.emit({ type: "item.updated", item });
      return { item, deduplicated: true };
    }

    const id = makeId("upd");
    const inserted = await this.db
      .insertInto("updates")
      .values({
        id,
        category: input.category,
        status: "open",
        severity: input.severity,
        title: input.title,
        summary: input.summary,
        body_md: input.bodyMd ?? null,
        dedupe_key: input.dedupeKey ?? null,
        occurrence_count: 1,
        revision: 1,
        source: input.source ?? null,
        links_json: JSON.stringify(input.links ?? []),
        metadata_json: JSON.stringify(input.metadata ?? {}),
        created_at: ts,
        updated_at: ts,
        last_seen_at: ts,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.appendItemEvent(
      id,
      "update.created",
      `Update recorded (${input.category})`,
    );

    const item = fromUpdate(inserted);
    this.emit({ type: "item.created", item });
    return { item, deduplicated: false };
  }

  async resolveDecision(
    input: ResolveDecisionInput,
    resolvedVia: ResolvedVia,
  ): Promise<{
    item: VectorItem;
    resolution: Resolution;
    mcpEvent: McpEventRecord;
  }> {
    const existing = await this.db
      .selectFrom("decisions")
      .selectAll()
      .where("id", "=", input.itemId)
      .executeTakeFirst();

    if (!existing) {
      const other = await this.db
        .selectFrom("all_items")
        .select("kind")
        .where("id", "=", input.itemId)
        .executeTakeFirst();
      if (other) {
        throw new VectorError(
          `Item ${input.itemId} is a ${other.kind}, not a decision`,
          "INVALID_KIND",
          400,
        );
      }
      throw new VectorError(
        `Decision not found: ${input.itemId}`,
        "NOT_FOUND",
        404,
      );
    }

    if (
      input.expectedRevision !== undefined &&
      existing.revision !== input.expectedRevision
    ) {
      throw new VectorError(
        `Revision mismatch: expected ${input.expectedRevision}, current is ${existing.revision}`,
        "REVISION_CONFLICT",
        409,
      );
    }

    const options = safeParseJson<DecisionOption[]>(existing.options_json, []);
    const answer = input.answer?.trim() || null;
    const note = input.note?.trim() || null;
    // Keep the decision's option order, whatever order the caller sent.
    const requested = new Set(input.optionIds ?? []);
    const optionIds = options.filter((o) => requested.has(o.id)).map((o) => o.id);
    const unknown = [...requested].filter((id) => !optionIds.includes(id));

    if (input.action === "answered") {
      if (unknown.length > 0) {
        throw new VectorError(
          `Unknown option id(s) ${unknown.map((id) => `'${id}'`).join(", ")} for decision ${input.itemId}`,
          "INVALID_OPTION",
          400,
        );
      }
      if (optionIds.length === 0 && !answer) {
        throw new VectorError(
          "An 'answered' resolution needs optionIds, an answer, or both",
          "INVALID_OPTION",
          400,
        );
      }
      if (optionIds.length > 1 && existing.multi_select !== 1) {
        throw new VectorError(
          `Decision ${input.itemId} allows one option; got ${optionIds.length}`,
          "INVALID_OPTION",
          400,
        );
      }
    } else if (requested.size > 0 || answer) {
      throw new VectorError(
        `optionIds and answer go with action 'answered', not '${input.action}'`,
        "INVALID_OPTION",
        400,
      );
    }

    const ts = nowIso();
    const nextStatus: ItemStatus = input.action;

    const updatedRow = await this.db
      .updateTable("decisions")
      .set({
        status: nextStatus,
        revision: existing.revision + 1,
        updated_at: ts,
      })
      .where("id", "=", existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    const resolutionRow = await this.db
      .insertInto("resolutions")
      .values({
        id: makeId("res"),
        item_id: existing.id,
        action: input.action,
        option_ids_json: JSON.stringify(optionIds),
        answer,
        note,
        resolved_via: resolvedVia,
        metadata_json: JSON.stringify(input.metadata ?? {}),
        created_at: ts,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const choices = labelsFor(options, optionIds);
    const parts = [...choices.map((c) => `"${c}"`), ...(answer ? [`own answer "${answer}"`] : [])];
    const label = input.action === "answered" ? `answered ${parts.join(", ")}` : input.action;

    await this.appendItemEvent(
      existing.id,
      "decision.resolved",
      `Resolved as ${label} via ${resolvedVia}${note ? ` — note "${note}"` : ""}`,
      {
        action: input.action,
        optionIds,
        answer,
        resolvedVia,
      },
    );

    const item = fromDecision(updatedRow);
    const resolution = mapResolution(resolutionRow);
    const mcpEvent = await this.appendMcpEvent("decision.resolved", item, {
      itemId: item.id,
      category: item.category,
      action: resolution.action,
      optionIds: resolution.optionIds,
      choices,
      answer: resolution.answer,
      note: resolution.note,
      resolvedVia: resolution.resolvedVia,
      source: item.source,
      links: item.links,
      metadata: item.metadata,
      resolutionMetadata: resolution.metadata,
      decidedAt: resolution.createdAt,
    });

    this.emit({ type: "item.resolved", item, mcpEvent });
    return { item, resolution, mcpEvent };
  }

  async updateItem(
    input: UpdateItemInput,
    resolvedVia: ResolvedVia,
  ): Promise<{ item: VectorItem; mcpEvent?: McpEventRecord }> {
    const found = await this.db
      .selectFrom("all_items")
      .select(["id", "kind"])
      .where("id", "=", input.itemId)
      .executeTakeFirst();

    if (!found) {
      throw new VectorError(`Item not found: ${input.itemId}`, "NOT_FOUND", 404);
    }
    if (found.kind === "alert") return this.updateAlert(input, resolvedVia);
    if (input.reason) {
      throw new VectorError("Only an alert takes a reason.", "INVALID_REASON", 400);
    }

    const table = found.kind === "decision" ? "decisions" : "updates";
    const existing = await this.db
      .selectFrom(table)
      .selectAll()
      .where("id", "=", input.itemId)
      .executeTakeFirstOrThrow();

    const ts = nowIso();
    const mergedMetadata = input.metadata
      ? {
          ...safeParseJson<Metadata>(existing.metadata_json, {}),
          ...input.metadata,
        }
      : safeParseJson<Metadata>(existing.metadata_json, {});

    const nextStatus = input.status ?? (existing.status as ItemStatus);

    const updatedRow = await this.db
      .updateTable(table)
      .set({
        status: nextStatus,
        summary: input.summary ?? existing.summary,
        body_md: input.bodyMd ?? existing.body_md,
        links_json: input.links
          ? JSON.stringify(input.links)
          : existing.links_json,
        metadata_json: JSON.stringify(mergedMetadata),
        revision: existing.revision + 1,
        updated_at: ts,
      })
      .where("id", "=", existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    const statusChanged = existing.status !== nextStatus;
    if (statusChanged && nextStatus === "archived") {
      await this.db
        .insertInto("resolutions")
        .values({
          id: makeId("res"),
          item_id: existing.id,
          action: nextStatus,
          note: input.note?.trim() ? input.note.trim() : null,
          resolved_via: resolvedVia,
          metadata_json: "{}",
          created_at: ts,
        })
        .execute();
    }

    await this.appendItemEvent(
      existing.id,
      statusChanged ? `status.${nextStatus}` : "item.updated",
      statusChanged
        ? `Status changed from ${existing.status} to ${nextStatus} via ${resolvedVia}${input.note ? ` — "${input.note.trim()}"` : ""}`
        : `Item updated via ${resolvedVia}`,
      { status: nextStatus, resolvedVia, note: input.note?.trim() || null },
    );

    const item =
      found.kind === "decision"
        ? fromDecision(updatedRow as DecisionRow)
        : fromUpdate(updatedRow as UpdateRow);
    this.emit({ type: "item.updated", item });
    return { item };
  }

  /** A person or agent changes an alert's status or data. */
  private async updateAlert(
    input: UpdateItemInput,
    resolvedVia: ResolvedVia,
  ): Promise<{ item: VectorItem; mcpEvent?: McpEventRecord }> {
    const existing = await this.db
      .selectFrom("alerts")
      .selectAll()
      .where("id", "=", input.itemId)
      .executeTakeFirstOrThrow();

    const previous = existing.status as AlertStatus;
    const nextStatus = (input.status ?? previous) as AlertStatus;
    if (!ALERT_STATUSES.includes(nextStatus)) {
      throw new VectorError(
        `An alert's status is one of ${ALERT_STATUSES.join(", ")}; got '${nextStatus}'`,
        "INVALID_STATUS",
        400,
      );
    }

    const reason = input.reason ?? null;
    if (reason && (nextStatus !== "resolved" || previous === "resolved")) {
      throw new VectorError(
        'A reason goes only with closing an alert that is not resolved yet: set status "resolved".',
        "INVALID_REASON",
        400,
      );
    }

    const ts = nowIso();
    const note = input.note?.trim() || null;
    const summary = input.summary ?? existing.summary;
    const body = input.bodyMd ?? existing.body_md;
    const links = input.links ? JSON.stringify(input.links) : existing.links_json;
    const metadata = input.metadata
      ? JSON.stringify({ ...safeParseJson<Metadata>(existing.metadata_json, {}), ...input.metadata })
      : existing.metadata_json;

    const changes: AlertChange[] = [];
    if (summary !== existing.summary) changes.push("summary");
    if (body !== existing.body_md) changes.push("bodyMd");
    if (links !== existing.links_json) changes.push("links");
    if (metadata !== existing.metadata_json) changes.push("metadata");
    const statusChanged = nextStatus !== previous;
    if (statusChanged) changes.push("status");
    const reopened = statusChanged && previous === "resolved" && nextStatus === "firing";

    const updated = await this.db
      .updateTable("alerts")
      .set({
        status: nextStatus,
        summary,
        body_md: body,
        links_json: links,
        metadata_json: metadata,
        revision: existing.revision + 1,
        updated_at: ts,
        fired_at: reopened ? ts : existing.fired_at,
        resolved_at:
          nextStatus === "resolved" ? (previous === "resolved" ? existing.resolved_at : ts) : null,
      })
      .where("id", "=", existing.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    if (statusChanged && nextStatus !== "firing") {
      await this.db
        .insertInto("resolutions")
        .values({
          id: makeId("res"),
          item_id: existing.id,
          action: nextStatus,
          note,
          reason,
          resolved_via: resolvedVia,
          metadata_json: "{}",
          created_at: ts,
        })
        .execute();
    }

    await this.appendTimeline(updated, {
      kind: statusChanged ? "status" : "edit",
      actor: resolvedVia,
      state: null,
      previousStatus: previous,
      changes,
      note,
      reason,
      at: ts,
    });

    const item = fromAlert(updated);
    let mcpEvent: McpEventRecord | undefined;
    if (statusChanged) {
      mcpEvent = await this.appendMcpEvent("alert.updated", item, {
        ...alertEventPayload(item, previous, item.severity, ts),
        note,
        resolvedVia,
        reason,
      });
    }

    this.emit({ type: "item.updated", item, mcpEvent, reopened, ...(reason ? { reason } : {}) });
    return { item, mcpEvent };
  }

  async getItem(input: GetItemInput): Promise<ItemDetail | null> {
    let query = this.db.selectFrom("all_items").selectAll();
    if (input.itemId) {
      query = query.where("id", "=", input.itemId);
    } else if (input.dedupeKey) {
      query = query
        .where("dedupe_key", "=", input.dedupeKey)
        .orderBy("updated_at", "desc");
    } else {
      return null;
    }

    const row = await query.executeTakeFirst();
    if (!row) return null;

    const [resolutionRows, eventRows, timelineRows] = await Promise.all([
      this.db
        .selectFrom("resolutions")
        .selectAll()
        .where("item_id", "=", row.id)
        .orderBy("created_at", "desc")
        .execute(),
      this.db
        .selectFrom("item_events")
        .selectAll()
        .where("item_id", "=", row.id)
        .orderBy("created_at", "desc")
        .execute(),
      row.kind === "alert"
        ? this.db
            .selectFrom("alert_timeline_entries")
            .selectAll()
            .where("alert_id", "=", row.id)
            .orderBy("seq", "asc")
            .execute()
        : Promise.resolve(null),
    ]);

    const resolutions = resolutionRows.map(mapResolution);
    const events = eventRows.map(mapItemEvent);

    return {
      ...mapItem(row),
      resolutions,
      events,
      latestResolution: resolutions[0] ?? null,
      ...(timelineRows ? { timeline: timelineRows.map(mapTimelineEntry) } : {}),
    };
  }

  /**
   * The latest alerts from one source that a person or agent resolved or
   * silenced, newest first, one entry per alert. An alert that fired again
   * since stays in the list, with its current status; one that a person or
   * agent reopened or acknowledged since does not.
   */
  async closedAlerts(source: string, limit = 10): Promise<ScoutClosedAlert[]> {
    const rows = await this.db
      .selectFrom("alert_timeline_entries as e")
      .innerJoin("alerts as a", "a.id", "e.alert_id")
      .select([
        "a.id as itemId",
        "a.dedupe_key as dedupeKey",
        "a.title as title",
        "a.severity as severity",
        "a.status as status",
        "e.status as closedAs",
        "e.actor as closedBy",
        "e.reason as reason",
        "e.note as note",
        "e.created_at as closedAt",
      ])
      .where("a.source", "=", source)
      .where("e.kind", "=", "status")
      .where("e.actor", "in", ["ui", "mcp"])
      .orderBy("e.seq", "desc")
      .limit(limit * 5)
      .execute();
    const seen = new Set<string>();
    const closed: ScoutClosedAlert[] = [];
    // The latest status a person or agent set decides: a reopen or an
    // acknowledge after the close takes the alert off the list.
    for (const r of rows) {
      if (seen.has(r.itemId)) continue;
      seen.add(r.itemId);
      if (r.closedAs !== "resolved" && r.closedAs !== "silenced") continue;
      closed.push({
        itemId: r.itemId,
        dedupeKey: r.dedupeKey,
        title: r.title,
        severity: r.severity,
        status: r.status as AlertStatus,
        closedAs: r.closedAs as "resolved" | "silenced",
        closedBy: r.closedBy as ResolvedVia,
        reason: (r.reason as AlertCloseReason | null) ?? null,
        note: r.note,
        closedAt: r.closedAt,
      });
      if (closed.length === limit) break;
    }
    return closed;
  }

  async listItems(input: Partial<ListItemsInput> = {}): Promise<VectorItem[]> {
    let query = this.db.selectFrom("all_items").selectAll();

    if (input.kind) {
      query = query.where("kind", "=", input.kind);
    }
    if (input.category) {
      query = query.where("category", "=", input.category);
    }
    if (input.status) {
      query = query.where("status", "=", input.status);
    }
    if (input.severity) {
      query = query.where("severity", "=", input.severity);
    }
    if (input.source) {
      query = query.where("source", "=", input.source);
    }
    if (input.since) {
      query = query.where("updated_at", ">=", input.since);
    }
    if (input.search?.trim()) {
      const pattern = `%${input.search.trim()}%`;
      query = query.where((eb) =>
        eb.or([
          eb("title", "like", pattern),
          eb("summary", "like", pattern),
          eb("source", "like", pattern),
          eb("category", "like", pattern),
        ]),
      );
    }

    const rows = await query
      .orderBy("updated_at", "desc")
      .limit(input.limit ?? 50)
      .execute();

    return rows.map(mapItem);
  }

  async listLedger(
    limit: number = 100,
  ): Promise<Array<Resolution & { itemTitle: string; itemKind: VectorItem["kind"]; itemCategory: string; itemSource: string | null; choices: string[] }>> {
    const rows = await this.db
      .selectFrom("resolutions")
      .innerJoin("all_items", "all_items.id", "resolutions.item_id")
      .select([
        "resolutions.id",
        "resolutions.item_id",
        "resolutions.action",
        "resolutions.option_ids_json",
        "resolutions.answer",
        "resolutions.note",
        "resolutions.reason",
        "resolutions.resolved_via",
        "resolutions.metadata_json",
        "resolutions.created_at",
        "all_items.title as item_title",
        "all_items.kind as item_kind",
        "all_items.category as item_category",
        "all_items.source as item_source",
        "all_items.options_json as item_options_json",
      ])
      .orderBy("resolutions.created_at", "desc")
      .limit(limit)
      .execute();

    return rows.map((row) => ({
      id: row.id,
      itemId: row.item_id,
      action: row.action as Resolution["action"],
      optionIds: safeParseJson<string[]>(row.option_ids_json, []),
      answer: row.answer,
      note: row.note,
      reason: (row.reason as AlertCloseReason | null) ?? null,
      resolvedVia: row.resolved_via,
      metadata: safeParseJson<Metadata>(row.metadata_json, {}),
      createdAt: row.created_at,
      itemTitle: row.item_title,
      itemKind: row.item_kind,
      itemCategory: row.item_category,
      itemSource: row.item_source,
      choices: labelsFor(
        safeParseJson<DecisionOption[]>(row.item_options_json, []),
        safeParseJson<string[]>(row.option_ids_json, []),
      ),
    }));
  }

  async getStats(
    activeMcpSessions: number = 0,
    activeEventSubscribers: number = 0,
  ): Promise<StatsSummary> {
    const [items, resCount, latestEvent] = await Promise.all([
      this.db
        .selectFrom("all_items")
        .select(["kind", "status", "category", "source"])
        .execute(),
      this.db
        .selectFrom("resolutions")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .executeTakeFirst(),
      this.db
        .selectFrom("mcp_events")
        .select("cursor")
        .orderBy("cursor", "desc")
        .limit(1)
        .executeTakeFirst(),
    ]);

    let pendingDecisions = 0;
    let firingAlerts = 0;
    let openUpdates = 0;
    const categorySet = new Set<string>();
    const sourceSet = new Set<string>();

    for (const item of items) {
      if (item.kind === "decision" && (item.status === "pending" || item.status === "held")) {
        pendingDecisions++;
      } else if (item.kind === "alert" && item.status === "firing") {
        firingAlerts++;
      } else if (item.kind === "update" && item.status === "open") {
        openUpdates++;
      }
      if (item.category) categorySet.add(item.category);
      if (item.source) sourceSet.add(item.source);
    }

    return {
      pendingDecisions,
      firingAlerts,
      openUpdates,
      totalResolutions: Number(resCount?.count ?? 0),
      categories: Array.from(categorySet).sort(),
      sources: Array.from(sourceSet).sort(),
      activeMcpSessions,
      activeEventSubscribers,
      latestCursor: latestEvent?.cursor ?? 0,
    };
  }

  async pollMcpEvents(params: {
    eventType?: McpEventType;
    afterCursor?: number;
    limit?: number;
    filter?: SubscriptionFilter;
  }): Promise<{ events: McpEventRecord[]; nextCursor: number }> {
    let query = this.db
      .selectFrom("mcp_events")
      .selectAll()
      .where("cursor", ">", params.afterCursor ?? 0);

    if (params.eventType) {
      query = query.where("event_type", "=", params.eventType);
    }

    const rows = await query
      .orderBy("cursor", "asc")
      .limit(Math.min(params.limit ?? 50, 200))
      .execute();

    const mapped = rows.map(mapMcpEvent);
    const filtered = params.filter
      ? mapped.filter((e) => matchesEventFilter(e, params.filter!))
      : mapped;

    const nextCursor =
      mapped.length > 0
        ? mapped[mapped.length - 1]!.cursor
        : (params.afterCursor ?? 0);

    return { events: filtered, nextCursor };
  }

  async createSubscription(params: {
    eventType: McpEventType;
    deliveryMode: "push" | "poll" | "webhook";
    filter?: SubscriptionFilter;
    webhookUrl?: string;
    webhookSecret?: string;
    sessionId?: string;
    afterCursor?: number;
  }): Promise<McpSubscription> {
    const id = makeId("sub");
    const row = await this.db
      .insertInto("mcp_subscriptions")
      .values({
        id,
        event_type: params.eventType,
        delivery_mode: params.deliveryMode,
        filter_json: JSON.stringify(params.filter ?? {}),
        webhook_url: params.webhookUrl ?? null,
        webhook_secret: params.webhookSecret ?? null,
        session_id: params.sessionId ?? null,
        last_cursor: params.afterCursor ?? 0,
        created_at: nowIso(),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    return mapSubscription(row);
  }

  async deleteSubscription(id: string): Promise<boolean> {
    const res = await this.db
      .deleteFrom("mcp_subscriptions")
      .where("id", "=", id)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  async getSubscription(id: string): Promise<McpSubscription | null> {
    const row = await this.db
      .selectFrom("mcp_subscriptions")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    return row ? mapSubscription(row) : null;
  }

  async listSubscriptions(
    eventType?: McpEventType,
  ): Promise<McpSubscription[]> {
    let query = this.db.selectFrom("mcp_subscriptions").selectAll();
    if (eventType) {
      query = query.where("event_type", "=", eventType);
    }
    const rows = await query.execute();
    return rows.map(mapSubscription);
  }

  async updateSubscriptionCursor(id: string, cursor: number): Promise<void> {
    await this.db
      .updateTable("mcp_subscriptions")
      .set({ last_cursor: cursor })
      .where("id", "=", id)
      .execute();
  }
}
