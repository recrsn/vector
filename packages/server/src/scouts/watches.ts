import {
  DEFAULT_WATCH_WINDOW_MINUTES,
  SCOUT_WATCH_OPEN,
  type ScoutCheckInput,
  type ScoutCloseWatchInput,
  type ScoutEvent,
  type ScoutEventInput,
  ScoutEventInputSchema,
  type ScoutEventKind,
  type ScoutMemory,
  type ScoutMemoryInput,
  type ScoutObservation,
  type ScoutRecipe,
  type ScoutRequester,
  type ScoutRunMemory,
  type ScoutSignal,
  type ScoutSignalInput,
  type ScoutSignalStatus,
  type ScoutWatch,
  type ScoutWatchInput,
  type ScoutWake,
  type ScoutWatchStatus,
  nextWake,
  signalKey,
} from "@vector/shared";
import { type Kysely, sql } from "kysely";
import type { Database, ScoutMemoryRow, ScoutSignalRow, ScoutWatchRow } from "../db/types.ts";
import { VectorError } from "../store.ts";

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

function parse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const OPEN = [...SCOUT_WATCH_OPEN] as string[];
/** How many recent events a run starts with. */
const RUN_EVENTS = 12;

function mapEvent(row: { id: string; scout_id: string; run_id: string | null; kind: string; title: string; body_md: string; created_at: string }): ScoutEvent {
  return {
    id: row.id,
    scoutId: row.scout_id,
    runId: row.run_id,
    kind: row.kind as ScoutEventKind,
    title: row.title,
    bodyMd: row.body_md,
    createdAt: row.created_at,
  };
}

function mapSignal(row: ScoutSignalRow): ScoutSignal {
  return {
    id: row.id,
    scoutId: row.scout_id,
    watchId: row.watch_id,
    key: row.key,
    name: row.name,
    recipe: row.recipe_json ? parse<ScoutRecipe | null>(row.recipe_json, null) : null,
    request: row.request,
    expect: row.expect,
    breachAfter: row.breach_after,
    unit: row.unit,
    limit: row.limit_value,
    status: row.status as ScoutSignalStatus,
    lastValue: row.last_value,
    lastNum: row.last_num,
    lastNote: row.last_note,
    lastCheckedAt: row.last_checked_at,
    requestedBy: parse(row.requested_by_json, { kind: "run" }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapWatch(row: ScoutWatchRow, signals: ScoutSignal[]): ScoutWatch {
  return {
    id: row.id,
    scoutId: row.scout_id,
    key: row.key,
    title: row.title,
    url: row.url,
    detailsMd: row.details_md,
    status: row.status as ScoutWatchStatus,
    windowMinutes: row.window_minutes,
    startedAt: row.started_at,
    closesAt: row.closes_at,
    closedAt: row.closed_at,
    verdictMd: row.verdict_md,
    checkAt: row.check_at,
    checkReason: row.check_reason,
    wakeHandledAt: row.wake_handled_at,
    createdBy: parse(row.created_by_json, { kind: "run" }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    signals,
  };
}

function mapMemory(row: ScoutMemoryRow): ScoutMemory {
  return {
    key: row.key,
    scope: row.scope,
    body: row.body,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function describeRequester(by: ScoutRequester): string {
  if (by.kind === "run") return by.runId ? `run ${by.runId}` : "a run";
  if (by.kind === "setup") return "the setup thread";
  return by.name ? `${by.kind} ${by.name}` : by.kind;
}

/** How long Vector waits before it wakes a scout again after a run woken for a watch did not succeed. */
export const WAKE_RETRY_MINUTES = 15;

/**
 * The check time an input asks for: undefined leaves it, null clears it. A
 * time in the past means now.
 */
function requestedCheck(input: ScoutWatchInput, now: string): { at: string; reason: string | null } | null | undefined {
  if (input.checkInMinutes !== undefined) {
    return { at: new Date(Date.parse(now) + input.checkInMinutes * 60_000).toISOString(), reason: input.checkReason ?? null };
  }
  if (input.checkAt === null) return null;
  if (input.checkAt === undefined) return undefined;
  const at = Math.max(Date.parse(input.checkAt), Date.parse(now));
  return { at: new Date(at).toISOString(), reason: input.checkReason ?? null };
}

/**
 * Watches, signals, observations and memories of scouts. Every write is an
 * upsert on a stable key, so a repeated call returns what is there.
 */
export class WatchStore {
  constructor(private readonly db: Kysely<Database>) {}

  private async signalsOf(watchIds: string[]): Promise<Map<string, ScoutSignal[]>> {
    const bySignal = new Map<string, ScoutSignal[]>();
    if (!watchIds.length) return bySignal;
    const rows = await this.db
      .selectFrom("scout_signals")
      .selectAll()
      .where("watch_id", "in", watchIds)
      .orderBy("created_at")
      .orderBy(sql`rowid`)
      .execute();
    for (const row of rows) {
      const list = bySignal.get(row.watch_id!) ?? [];
      list.push(mapSignal(row));
      bySignal.set(row.watch_id!, list);
    }
    return bySignal;
  }

  private async withSignals(rows: ScoutWatchRow[]): Promise<ScoutWatch[]> {
    const signals = await this.signalsOf(rows.map((r) => r.id));
    return rows.map((r) => mapWatch(r, signals.get(r.id) ?? []));
  }

  /** A watch by id or key. Keys are stored lowercase; ids are lowercase too. */
  private async watchRow(scoutId: string, rawRef: string): Promise<ScoutWatchRow> {
    const ref = rawRef.trim().toLowerCase();
    const row = await this.db
      .selectFrom("scout_watches")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .where((eb) => eb.or([eb("id", "=", ref), eb("key", "=", ref)]))
      .executeTakeFirst();
    if (!row) throw new VectorError(`No watch ${ref} on this scout.`, "NOT_FOUND", 404);
    return row;
  }

  async getWatch(scoutId: string, ref: string, observations = 0): Promise<ScoutWatch> {
    const [watch] = await this.withSignals([await this.watchRow(scoutId, ref)]);
    if (observations > 0) {
      for (const signal of watch!.signals) signal.observations = await this.observations(signal.id, observations);
    }
    return watch!;
  }

  /** Open watches first (oldest first), then closed ones (newest first). */
  async listWatches(scoutId: string, opts: { open?: boolean; closedLimit?: number } = {}): Promise<ScoutWatch[]> {
    const open = await this.db
      .selectFrom("scout_watches")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .where("status", "in", OPEN)
      .orderBy("created_at")
      .orderBy(sql`rowid`)
      .execute();
    const closed =
      opts.open === true
        ? []
        : await this.db
            .selectFrom("scout_watches")
            .selectAll()
            .where("scout_id", "=", scoutId)
            .where("status", "not in", OPEN)
            .orderBy("closed_at", "desc")
            .limit(opts.closedLimit ?? 20)
            .execute();
    return this.withSignals([...open, ...closed]);
  }

  /**
   * Create the watch for a subject, or return the one with its key. Fields
   * that are sent replace the stored ones. `start` starts a pending window.
   */
  async openWatch(
    scoutId: string,
    input: ScoutWatchInput,
    by: ScoutRequester,
  ): Promise<{ watch: ScoutWatch; created: boolean; started: boolean }> {
    const now = nowIso();
    const existing = await this.db
      .selectFrom("scout_watches")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .where("key", "=", input.key)
      .executeTakeFirst();
    let id: string;
    let started = false;
    if (!existing) {
      id = makeId("wch");
      const windowMinutes = input.windowMinutes ?? DEFAULT_WATCH_WINDOW_MINUTES;
      started = input.start === true;
      const check = requestedCheck(input, now);
      await this.db
        .insertInto("scout_watches")
        .values({
          id,
          scout_id: scoutId,
          key: input.key,
          title: input.title ?? input.key,
          url: input.url ?? null,
          details_md: input.detailsMd ?? "",
          status: started ? "watching" : "pending",
          window_minutes: windowMinutes,
          started_at: started ? now : null,
          closes_at: started ? new Date(Date.parse(now) + windowMinutes * 60_000).toISOString() : null,
          closed_at: null,
          verdict_md: null,
          check_at: check?.at ?? null,
          check_reason: check ? check.reason : null,
          wake_handled_at: null,
          created_by_json: JSON.stringify(by),
          created_at: now,
          updated_at: now,
        })
        // Two writers at once: the second keeps the first's row.
        .onConflict((oc) => oc.columns(["scout_id", "key"]).doNothing())
        .execute();
    } else {
      id = existing.id;
      const windowMinutes = input.windowMinutes ?? existing.window_minutes;
      started = input.start === true && existing.status === "pending";
      const check = requestedCheck(input, now);
      await this.db
        .updateTable("scout_watches")
        .set({
          ...(input.title ? { title: input.title } : {}),
          ...(input.url ? { url: input.url } : {}),
          ...(input.detailsMd ? { details_md: input.detailsMd } : {}),
          ...(check === null ? { check_at: null, check_reason: null } : {}),
          ...(check ? { check_at: check.at, check_reason: check.reason } : {}),
          ...(check === undefined && input.checkReason ? { check_reason: input.checkReason } : {}),
          window_minutes: windowMinutes,
          ...(started
            ? {
                status: "watching",
                started_at: now,
                closes_at: new Date(Date.parse(now) + windowMinutes * 60_000).toISOString(),
              }
            : {}),
          // A new window length moves the end of a running window.
          ...(!started && existing.status === "watching" && input.windowMinutes && existing.started_at
            ? { closes_at: new Date(Date.parse(existing.started_at) + windowMinutes * 60_000).toISOString() }
            : {}),
          updated_at: now,
        })
        .where("id", "=", id)
        .execute();
    }
    const row = await this.watchRow(scoutId, input.key);
    for (const signal of input.signals ?? []) await this.upsertSignal(scoutId, row.id, signal, by);
    return { watch: await this.getWatch(scoutId, row.id), created: !existing && row.id === id, started };
  }

  /**
   * Add a signal, or change the one with its key. A null watch makes it a
   * standing signal. Only the scout, its setup thread or a person revive a
   * retired signal; another agent asking again gets the retired one back.
   */
  async upsertSignal(
    scoutId: string,
    watchRef: string | null,
    input: ScoutSignalInput,
    by: ScoutRequester,
  ): Promise<{ signal: ScoutSignal; created: boolean }> {
    const watchId = watchRef ? (await this.watchRow(scoutId, watchRef)).id : null;
    const key = input.key ?? signalKey(input.name);
    const now = nowIso();
    const find = () =>
      this.db
        .selectFrom("scout_signals")
        .selectAll()
        .where("scout_id", "=", scoutId)
        .where("key", "=", key)
        .where((eb) => (watchId ? eb("watch_id", "=", watchId) : eb("watch_id", "is", null)))
        .executeTakeFirst();
    const existing = await find();
    if (!existing) {
      await this.db
        .insertInto("scout_signals")
        .values({
          id: makeId("sig"),
          scout_id: scoutId,
          watch_id: watchId,
          key,
          name: input.name,
          request: input.request ?? "",
          recipe_json: input.recipe ? JSON.stringify(input.recipe) : null,
          expect: input.expect ?? "",
          breach_after: input.breachAfter ?? 1,
          unit: input.unit ?? null,
          limit_value: input.limit ?? null,
          status: "new",
          last_value: null,
          last_num: null,
          last_note: null,
          last_checked_at: null,
          requested_by_json: JSON.stringify(by),
          created_at: now,
          updated_at: now,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
      const row = await find();
      return { signal: mapSignal(row!), created: true };
    }
    const revive = existing.status === "retired" && by.kind !== "agent";
    // The scout's own prose was a stand-in for the recipe; a request from someone else stays.
    const ownRequest = parse<ScoutRequester>(existing.requested_by_json, { kind: "run" }).kind === "run";
    const request = input.request ?? (input.recipe && ownRequest ? "" : undefined);
    await this.db
      .updateTable("scout_signals")
      .set({
        name: input.name,
        ...(request !== undefined ? { request } : {}),
        ...(input.recipe !== undefined ? { recipe_json: input.recipe ? JSON.stringify(input.recipe) : null } : {}),
        ...(input.expect !== undefined ? { expect: input.expect } : {}),
        ...(input.breachAfter !== undefined ? { breach_after: input.breachAfter } : {}),
        ...(input.unit !== undefined ? { unit: input.unit } : {}),
        ...(input.limit !== undefined ? { limit_value: input.limit } : {}),
        ...(revive ? { status: "new", last_note: null } : {}),
        updated_at: now,
      })
      .where("id", "=", existing.id)
      .execute();
    return { signal: mapSignal((await find())!), created: false };
  }

  async retireSignal(scoutId: string, signalId: string, note: string): Promise<ScoutSignal> {
    const res = await this.db
      .updateTable("scout_signals")
      .set({ status: "retired", last_note: note, updated_at: nowIso() })
      .where("id", "=", signalId)
      .where("scout_id", "=", scoutId)
      .executeTakeFirst();
    if (!res.numUpdatedRows) throw new VectorError(`No signal ${signalId} on this scout.`, "NOT_FOUND", 404);
    return this.getSignal(scoutId, signalId);
  }

  async getSignal(scoutId: string, signalId: string): Promise<ScoutSignal> {
    const row = await this.db
      .selectFrom("scout_signals")
      .selectAll()
      .where("id", "=", signalId)
      .where("scout_id", "=", scoutId)
      .executeTakeFirst();
    if (!row) throw new VectorError(`No signal ${signalId} on this scout.`, "NOT_FOUND", 404);
    return mapSignal(row);
  }

  async standingSignals(scoutId: string): Promise<ScoutSignal[]> {
    const rows = await this.db
      .selectFrom("scout_signals")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .where("watch_id", "is", null)
      .orderBy("created_at")
      .orderBy(sql`rowid`)
      .execute();
    return rows.map(mapSignal);
  }

  /**
   * Save check results. All are checked first, so a bad id saves nothing.
   * Each observation keeps the raw result. A signal with breachAfter N
   * becomes a breach only on its Nth breach in a row; unknown results
   * between them neither count nor break the run.
   */
  async recordChecks(scoutId: string, runId: string | null, checks: ScoutCheckInput[]): Promise<ScoutSignal[]> {
    const ids = [...new Set(checks.map((c) => c.signalId))];
    const rows = ids.length
      ? await this.db
          .selectFrom("scout_signals")
          .select(["id", "status", "breach_after"])
          .where("scout_id", "=", scoutId)
          .where("id", "in", ids)
          .execute()
      : [];
    const missing = ids.filter((id) => !rows.some((r) => r.id === id));
    if (missing.length) throw new VectorError(`No signal ${missing.join(", ")} on this scout.`, "NOT_FOUND", 404);
    const retired = rows.filter((r) => r.status === "retired").map((r) => r.id);
    if (retired.length) throw new VectorError(`Signal ${retired.join(", ")} is retired. Add it again to check it.`, "RETIRED", 409);
    const breachAfter = new Map(rows.map((r) => [r.id, r.breach_after]));
    const at = nowIso();
    await this.db.transaction().execute(async (trx) => {
      for (const check of checks) {
        let status: string = check.status;
        let note = check.note ?? null;
        const needed = breachAfter.get(check.signalId) ?? 1;
        if (check.status === "breach" && needed > 1) {
          const earlier = await trx
            .selectFrom("scout_observations")
            .select("status")
            .where("signal_id", "=", check.signalId)
            .where("status", "!=", "unknown")
            .orderBy("id", "desc")
            .limit(needed - 1)
            .execute();
          let streak = 1;
          for (const o of earlier) {
            if (o.status !== "breach") break;
            streak += 1;
          }
          if (streak < needed) {
            status = "ok";
            note = `Breach ${streak} of ${needed} in a row: not a breach yet.${note ? ` ${note}` : ""}`;
          }
        }
        await trx
          .insertInto("scout_observations")
          .values({
            signal_id: check.signalId,
            scout_id: scoutId,
            run_id: runId,
            at,
            status: check.status,
            value: check.value ?? null,
            num: check.number ?? null,
            note: check.note ?? null,
          })
          .execute();
        await trx
          .updateTable("scout_signals")
          .set({
            status,
            last_value: check.value ?? null,
            ...(check.number !== undefined ? { last_num: check.number } : {}),
            last_note: note,
            last_checked_at: at,
            updated_at: at,
          })
          .where("id", "=", check.signalId)
          .execute();
      }
    });
    return Promise.all(ids.map((id) => this.getSignal(scoutId, id)));
  }

  async observations(signalId: string, limit = 20): Promise<ScoutObservation[]> {
    const rows = await this.db
      .selectFrom("scout_observations")
      .select(["at", "status", "value", "num", "note", "run_id"])
      .where("signal_id", "=", signalId)
      .orderBy("id", "desc")
      .limit(limit)
      .execute();
    return rows.map((r) => ({ at: r.at, status: r.status as ScoutObservation["status"], value: r.value, num: r.num, note: r.note, runId: r.run_id }));
  }

  /** The latest results of many signals, newest first, in one query. */
  async observationsFor(signalIds: string[], limit = 20): Promise<Map<string, ScoutObservation[]>> {
    const bySignal = new Map<string, ScoutObservation[]>();
    if (!signalIds.length) return bySignal;
    const ranked = this.db
      .selectFrom("scout_observations")
      .select(["signal_id", "at", "status", "value", "num", "note", "run_id", sql<number>`row_number() over (partition by signal_id order by id desc)`.as("rn")])
      .where("signal_id", "in", signalIds)
      .as("ranked");
    const rows = await this.db.selectFrom(ranked).selectAll().where("rn", "<=", limit).orderBy("signal_id").orderBy("rn").execute();
    for (const r of rows) {
      const list = bySignal.get(r.signal_id) ?? [];
      list.push({ at: r.at, status: r.status as ScoutObservation["status"], value: r.value, num: r.num, note: r.note, runId: r.run_id });
      bySignal.set(r.signal_id, list);
    }
    return bySignal;
  }

  /** Every watch and standing signal, each signal with its latest results. */
  async watchesView(scoutId: string, observations = 20): Promise<{ watches: ScoutWatch[]; standing: ScoutSignal[] }> {
    const [watches, standing] = await Promise.all([this.listWatches(scoutId, { closedLimit: 30 }), this.standingSignals(scoutId)]);
    const signals = [...watches.flatMap((w) => w.signals), ...standing];
    const results = await this.observationsFor(
      signals.map((s) => s.id),
      observations,
    );
    for (const s of signals) s.observations = results.get(s.id) ?? [];
    return { watches, standing };
  }

  /** Open watches whose wake has come, with the wake. */
  async dueWakes(scoutId: string, now = new Date()): Promise<{ watch: ScoutWatch; wake: ScoutWake }[]> {
    const open = await this.listWatches(scoutId, { open: true });
    return open.flatMap((watch) => {
      const wake = nextWake(watch, now);
      return wake?.due ? [{ watch, wake }] : [];
    });
  }

  /** Mark the wakes of these watches up to `at` as seen by an analyst run. */
  async markWakesHandled(scoutId: string, watchIds: string[], at: string): Promise<void> {
    if (!watchIds.length) return;
    await this.db
      .updateTable("scout_watches")
      .set({ wake_handled_at: at, updated_at: nowIso() })
      .where("scout_id", "=", scoutId)
      .where("id", "in", watchIds)
      .where("status", "in", OPEN)
      .execute();
  }

  /**
   * A run woken for these watches did not succeed: count their wakes as
   * seen and look again in WAKE_RETRY_MINUTES, so a failing run does not
   * restart every tick.
   */
  async retryWakes(scoutId: string, watchIds: string[], handledAt: string, now = new Date()): Promise<void> {
    if (!watchIds.length) return;
    await this.db
      .updateTable("scout_watches")
      .set({
        wake_handled_at: handledAt,
        check_at: new Date(now.getTime() + WAKE_RETRY_MINUTES * 60_000).toISOString(),
        check_reason: sql`coalesce(check_reason, 'Look again: the run woken for this watch did not finish.')`,
        updated_at: nowIso(),
      })
      .where("scout_id", "=", scoutId)
      .where("id", "in", watchIds)
      .where("status", "in", OPEN)
      .execute();
  }

  /** How many watches are open, and the earliest wake among them. */
  async summary(scoutId: string, now = new Date()): Promise<{ openWatches: number; nextWakeAt: string | null }> {
    const rows = await this.db
      .selectFrom("scout_watches")
      .select(["status", "check_at", "check_reason", "closes_at", "wake_handled_at"])
      .where("scout_id", "=", scoutId)
      .where("status", "in", OPEN)
      .execute();
    const wakes = rows
      .map((r) =>
        nextWake(
          {
            status: r.status as ScoutWatchStatus,
            checkAt: r.check_at,
            checkReason: r.check_reason,
            closesAt: r.closes_at,
            wakeHandledAt: r.wake_handled_at,
          },
          now,
        ),
      )
      .filter((w): w is ScoutWake => w !== null)
      .map((w) => w.at)
      .sort();
    return { openWatches: rows.length, nextWakeAt: wakes[0] ?? null };
  }

  async closeWatch(scoutId: string, input: ScoutCloseWatchInput): Promise<ScoutWatch> {
    const row = await this.watchRow(scoutId, input.watch);
    if (!OPEN.includes(row.status)) {
      throw new VectorError(`Watch ${row.key} is already closed as ${row.status}.`, "CLOSED", 409);
    }
    const now = nowIso();
    await this.db
      .updateTable("scout_watches")
      .set({ status: input.verdict, verdict_md: input.summaryMd, closed_at: now, check_at: null, check_reason: null, updated_at: now })
      .where("id", "=", row.id)
      .execute();
    return this.getWatch(scoutId, row.id);
  }

  async remember(scoutId: string, input: ScoutMemoryInput, by: ScoutRequester): Promise<ScoutMemory> {
    const now = nowIso();
    const updatedBy = describeRequester(by);
    await this.db
      .insertInto("scout_memories")
      .values({
        scout_id: scoutId,
        key: input.key,
        scope: input.scope ?? "scout",
        body: input.body,
        updated_by: updatedBy,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc.columns(["scout_id", "key"]).doUpdateSet({
          body: input.body,
          ...(input.scope ? { scope: input.scope } : {}),
          updated_by: updatedBy,
          updated_at: now,
        }),
      )
      .execute();
    const row = await this.db
      .selectFrom("scout_memories")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .where("key", "=", input.key)
      .executeTakeFirstOrThrow();
    return mapMemory(row);
  }

  async forget(scoutId: string, key: string): Promise<boolean> {
    const res = await this.db.deleteFrom("scout_memories").where("scout_id", "=", scoutId).where("key", "=", key).executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  /** Memories, newest first. `query` matches the key, scope or body. */
  async listMemories(scoutId: string, opts: { scope?: string; query?: string } = {}): Promise<ScoutMemory[]> {
    let q = this.db.selectFrom("scout_memories").selectAll().where("scout_id", "=", scoutId);
    if (opts.scope) q = q.where("scope", "=", opts.scope);
    if (opts.query) {
      const like = `%${opts.query}%`;
      q = q.where((eb) => eb.or([eb("key", "like", like), eb("scope", "like", like), eb("body", "like", like)]));
    }
    return (await q.orderBy("updated_at", "desc").execute()).map(mapMemory);
  }

  /** Log an event in the scout's history. */
  async logEvent(scoutId: string, runId: string | null, input: ScoutEventInput): Promise<ScoutEvent> {
    const parsed = ScoutEventInputSchema.parse(input);
    const row = {
      id: makeId("evt"),
      scout_id: scoutId,
      run_id: runId,
      kind: parsed.kind,
      title: parsed.title,
      body_md: parsed.bodyMd ?? "",
      created_at: nowIso(),
    };
    await this.db.insertInto("scout_events").values(row).execute();
    return mapEvent(row);
  }

  /** The scout's events, newest first. */
  async listEvents(scoutId: string, limit = 50): Promise<ScoutEvent[]> {
    const rows = await this.db
      .selectFrom("scout_events")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .orderBy("created_at", "desc")
      .orderBy(sql`rowid`, "desc")
      .limit(limit)
      .execute();
    return rows.map(mapEvent);
  }

  /** What a run starts with, except its open alerts, which live in the item store. */
  async runMemory(scoutId: string): Promise<Omit<ScoutRunMemory, "alerts" | "closedAlerts">> {
    const [watches, standing, memories, events] = await Promise.all([
      this.listWatches(scoutId, { open: true }),
      this.standingSignals(scoutId),
      this.listMemories(scoutId),
      this.listEvents(scoutId, RUN_EVENTS),
    ]);
    return { watches, standing, memories, events };
  }
}
