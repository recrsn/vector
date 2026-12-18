import {
  DEFAULT_WATCH_WINDOW_MINUTES,
  SCOUT_WATCH_OPEN,
  type ScoutCheckInput,
  type ScoutCloseWatchInput,
  type ScoutMemory,
  type ScoutMemoryInput,
  type ScoutObservation,
  type ScoutRequester,
  type ScoutRunMemory,
  type ScoutSignal,
  type ScoutSignalInput,
  type ScoutSignalStatus,
  type ScoutWatch,
  type ScoutWatchInput,
  type ScoutWatchStatus,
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

function mapSignal(row: ScoutSignalRow): ScoutSignal {
  return {
    id: row.id,
    scoutId: row.scout_id,
    watchId: row.watch_id,
    key: row.key,
    name: row.name,
    how: row.how,
    expect: row.expect,
    status: row.status as ScoutSignalStatus,
    lastValue: row.last_value,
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
      await this.db
        .updateTable("scout_watches")
        .set({
          ...(input.title ? { title: input.title } : {}),
          ...(input.url ? { url: input.url } : {}),
          ...(input.detailsMd ? { details_md: input.detailsMd } : {}),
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
          how: input.how ?? "",
          expect: input.expect ?? "",
          status: "new",
          last_value: null,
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
    await this.db
      .updateTable("scout_signals")
      .set({
        name: input.name,
        ...(input.how !== undefined ? { how: input.how } : {}),
        ...(input.expect !== undefined ? { expect: input.expect } : {}),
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

  /** Save check results. All are checked first, so a bad id saves nothing. */
  async recordChecks(scoutId: string, runId: string | null, checks: ScoutCheckInput[]): Promise<ScoutSignal[]> {
    const ids = [...new Set(checks.map((c) => c.signalId))];
    const rows = ids.length
      ? await this.db.selectFrom("scout_signals").select(["id", "status"]).where("scout_id", "=", scoutId).where("id", "in", ids).execute()
      : [];
    const missing = ids.filter((id) => !rows.some((r) => r.id === id));
    if (missing.length) throw new VectorError(`No signal ${missing.join(", ")} on this scout.`, "NOT_FOUND", 404);
    const retired = rows.filter((r) => r.status === "retired").map((r) => r.id);
    if (retired.length) throw new VectorError(`Signal ${retired.join(", ")} is retired. Add it again to check it.`, "RETIRED", 409);
    const at = nowIso();
    await this.db.transaction().execute(async (trx) => {
      for (const check of checks) {
        await trx
          .insertInto("scout_observations")
          .values({
            signal_id: check.signalId,
            scout_id: scoutId,
            run_id: runId,
            at,
            status: check.status,
            value: check.value ?? null,
            note: check.note ?? null,
          })
          .execute();
        await trx
          .updateTable("scout_signals")
          .set({
            status: check.status,
            last_value: check.value ?? null,
            last_note: check.note ?? null,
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
      .select(["at", "status", "value", "note", "run_id"])
      .where("signal_id", "=", signalId)
      .orderBy("id", "desc")
      .limit(limit)
      .execute();
    return rows.map((r) => ({ at: r.at, status: r.status as ScoutObservation["status"], value: r.value, note: r.note, runId: r.run_id }));
  }

  async closeWatch(scoutId: string, input: ScoutCloseWatchInput): Promise<ScoutWatch> {
    const row = await this.watchRow(scoutId, input.watch);
    if (!OPEN.includes(row.status)) {
      throw new VectorError(`Watch ${row.key} is already closed as ${row.status}.`, "CLOSED", 409);
    }
    const now = nowIso();
    await this.db
      .updateTable("scout_watches")
      .set({ status: input.verdict, verdict_md: input.summaryMd, closed_at: now, updated_at: now })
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

  /** What a run starts with. */
  async runMemory(scoutId: string): Promise<ScoutRunMemory> {
    const [watches, standing, memories] = await Promise.all([
      this.listWatches(scoutId, { open: true }),
      this.standingSignals(scoutId),
      this.listMemories(scoutId),
    ]);
    return { watches, standing, memories };
  }
}
