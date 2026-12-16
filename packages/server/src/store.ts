import type {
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
  ResolvedVia,
  ResolveDecisionInput,
  StatsSummary,
  UpdateItemInput,
  VectorItem,
  WaitResult,
} from "@vector/shared";
import type { Kysely } from "kysely";
import type {
  Database,
  ItemEventRow,
  ItemRow,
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

function mapResolution(row: ResolutionRow): Resolution {
  return {
    id: row.id,
    itemId: row.item_id,
    action: row.action as Resolution["action"],
    optionIds: safeParseJson<string[]>(row.option_ids_json, []),
    answer: row.answer,
    note: row.note,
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

const ACTIVE_STATUSES: Record<VectorItem["kind"], string[]> = {
  decision: ["pending", "held"],
  alert: ["firing", "acknowledged", "silenced"],
  update: ["open"],
};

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

  private async findActiveByDedupeKey(
    kind: VectorItem["kind"],
    dedupeKey: string,
  ): Promise<ItemRow | undefined> {
    return this.db
      .selectFrom("items")
      .selectAll()
      .where("kind", "=", kind)
      .where("dedupe_key", "=", dedupeKey)
      .where("status", "in", ACTIVE_STATUSES[kind])
      .orderBy("updated_at", "desc")
      .executeTakeFirst();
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
      ? await this.findActiveByDedupeKey("decision", input.dedupeKey)
      : undefined;

    if (existing) {
      const mergedMetadata = {
        ...safeParseJson<Metadata>(existing.metadata_json, {}),
        ...(input.metadata ?? {}),
      };
      const updated = await this.db
        .updateTable("items")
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

      const item = mapItem(updated);
      this.emit({ type: "item.updated", item });
      return { item, deduplicated: true };
    }

    const id = makeId("dec");
    const inserted = await this.db
      .insertInto("items")
      .values({
        id,
        kind: "decision",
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

    const item = mapItem(inserted);
    this.emit({ type: "item.created", item });
    return { item, deduplicated: false };
  }

  async recordAlert(
    input: RecordAlertInput,
  ): Promise<{ item: VectorItem; deduplicated: boolean }> {
    const ts = nowIso();
    const existing = await this.findActiveByDedupeKey("alert", input.dedupeKey);

    if (existing) {
      const nextStatus: ItemStatus =
        input.state === "resolved" ? "resolved" : (existing.status as ItemStatus);
      const mergedMetadata = {
        ...safeParseJson<Metadata>(existing.metadata_json, {}),
        ...(input.metadata ?? {}),
      };
      const updated = await this.db
        .updateTable("items")
        .set({
          title: input.title,
          summary: input.summary,
          body_md: input.bodyMd ?? existing.body_md,
          category: input.category,
          severity: input.severity,
          status: nextStatus,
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
        input.state === "resolved" ? "alert.resolved" : "alert.recurred",
        input.state === "resolved"
          ? "Alert resolved by source"
          : `Alert recurred (occurrence #${updated.occurrence_count})`,
        { state: input.state, occurrenceCount: updated.occurrence_count },
      );

      const item = mapItem(updated);
      let mcpEvent: McpEventRecord | undefined;
      if (existing.status !== nextStatus) {
        mcpEvent = await this.appendMcpEvent("alert.updated", item, {
          itemId: item.id,
          status: item.status,
          severity: item.severity,
          category: item.category,
          source: item.source,
          links: item.links,
          metadata: item.metadata,
          updatedAt: ts,
        });
      }
      this.emit({ type: "item.updated", item, mcpEvent });
      return { item, deduplicated: true };
    }

    const id = makeId("alt");
    const inserted = await this.db
      .insertInto("items")
      .values({
        id,
        kind: "alert",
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
        options_json: "[]",
        metadata_json: JSON.stringify(input.metadata ?? {}),
        created_at: ts,
        updated_at: ts,
        last_seen_at: ts,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await this.appendItemEvent(
      id,
      "alert.created",
      `Alert recorded (${input.severity}, ${input.state})`,
      { severity: input.severity, state: input.state },
    );

    const item = mapItem(inserted);
    this.emit({ type: "item.created", item });
    return { item, deduplicated: false };
  }

  async recordUpdate(
    input: RecordUpdateInput,
  ): Promise<{ item: VectorItem; deduplicated: boolean }> {
    const ts = nowIso();
    const existing = input.dedupeKey
      ? await this.findActiveByDedupeKey("update", input.dedupeKey)
      : undefined;

    if (existing) {
      const mergedMetadata = {
        ...safeParseJson<Metadata>(existing.metadata_json, {}),
        ...(input.metadata ?? {}),
      };
      const updated = await this.db
        .updateTable("items")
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

      const item = mapItem(updated);
      this.emit({ type: "item.updated", item });
      return { item, deduplicated: true };
    }

    const id = makeId("upd");
    const inserted = await this.db
      .insertInto("items")
      .values({
        id,
        kind: "update",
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
        options_json: "[]",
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

    const item = mapItem(inserted);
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
      .selectFrom("items")
      .selectAll()
      .where("id", "=", input.itemId)
      .executeTakeFirst();

    if (!existing) {
      throw new VectorError(
        `Decision not found: ${input.itemId}`,
        "NOT_FOUND",
        404,
      );
    }

    if (existing.kind !== "decision") {
      throw new VectorError(
        `Item ${input.itemId} is a ${existing.kind}, not a decision`,
        "INVALID_KIND",
        400,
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
      .updateTable("items")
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

    const item = mapItem(updatedRow);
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
    const existing = await this.db
      .selectFrom("items")
      .selectAll()
      .where("id", "=", input.itemId)
      .executeTakeFirst();

    if (!existing) {
      throw new VectorError(`Item not found: ${input.itemId}`, "NOT_FOUND", 404);
    }

    const ts = nowIso();
    const mergedMetadata = input.metadata
      ? {
          ...safeParseJson<Metadata>(existing.metadata_json, {}),
          ...input.metadata,
        }
      : safeParseJson<Metadata>(existing.metadata_json, {});

    const nextStatus = input.status ?? (existing.status as ItemStatus);

    const updatedRow = await this.db
      .updateTable("items")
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
    if (
      statusChanged &&
      (nextStatus === "acknowledged" ||
        nextStatus === "resolved" ||
        nextStatus === "silenced" ||
        nextStatus === "archived")
    ) {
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
      { status: nextStatus, resolvedVia },
    );

    const item = mapItem(updatedRow);
    let mcpEvent: McpEventRecord | undefined;
    if (existing.kind === "alert" && statusChanged) {
      mcpEvent = await this.appendMcpEvent("alert.updated", item, {
        itemId: item.id,
        status: item.status,
        severity: item.severity,
        category: item.category,
        source: item.source,
        note: input.note?.trim() || null,
        resolvedVia,
        links: item.links,
        metadata: item.metadata,
        updatedAt: ts,
      });
    }

    this.emit({ type: "item.updated", item, mcpEvent });
    return { item, mcpEvent };
  }

  async getItem(input: GetItemInput): Promise<ItemDetail | null> {
    let query = this.db.selectFrom("items").selectAll();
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

    const [resolutionRows, eventRows] = await Promise.all([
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
    ]);

    const resolutions = resolutionRows.map(mapResolution);
    const events = eventRows.map(mapItemEvent);

    return {
      ...mapItem(row),
      resolutions,
      events,
      latestResolution: resolutions[0] ?? null,
    };
  }

  async listItems(input: Partial<ListItemsInput> = {}): Promise<VectorItem[]> {
    let query = this.db.selectFrom("items").selectAll();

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
      .innerJoin("items", "items.id", "resolutions.item_id")
      .select([
        "resolutions.id",
        "resolutions.item_id",
        "resolutions.action",
        "resolutions.option_ids_json",
        "resolutions.answer",
        "resolutions.note",
        "resolutions.resolved_via",
        "resolutions.metadata_json",
        "resolutions.created_at",
        "items.title as item_title",
        "items.kind as item_kind",
        "items.category as item_category",
        "items.source as item_source",
        "items.options_json as item_options_json",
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
        .selectFrom("items")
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
