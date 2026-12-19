import {
  SCOUT_WATCH_OPEN,
  scoutSource,
  type ScoutChart,
  type ScoutChecks,
  type ScoutHistoryCell,
  type ScoutHistoryState,
  type ScoutPulse,
  type ScoutSignal,
  type ScoutWatchBrief,
} from "@vector/shared";
import { type Kysely, sql } from "kysely";
import type { Database } from "../db/types.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const HISTORY_DAYS = 30;
export const HISTORY_HOURS = 24;
/** A scout younger than this shows hours, not days. */
const HOURLY_AGE_MS = 2 * DAY_MS;

type Unit = "hour" | "day";
type Counts = Omit<ScoutHistoryCell, "state" | "start">;

/** The cell key of an instant: YYYY-MM-DDTHH or YYYY-MM-DD, in a zone `tz` minutes east of UTC. */
function cellKey(at: string | number, tz: number, unit: Unit): string {
  const ms = typeof at === "number" ? at : Date.parse(at);
  return new Date(ms + tz * 60_000).toISOString().slice(0, unit === "hour" ? 13 : 10);
}

/** The instant a cell key starts. */
function keyStart(key: string, tz: number): number {
  return Date.parse(key.length === 10 ? `${key}T00:00:00Z` : `${key}:00:00Z`) - tz * 60_000;
}

/**
 * The cells a scout has history for, oldest first: hours for a scout less
 * than two days old, else days, from its creation, at most 24 or 30.
 */
export function historyCells(createdAt: string, now: number, tz: number): { unit: Unit; keys: string[] } {
  const created = Date.parse(createdAt);
  const unit: Unit = now - created < HOURLY_AGE_MS ? "hour" : "day";
  const step = unit === "hour" ? HOUR_MS : DAY_MS;
  const max = unit === "hour" ? HISTORY_HOURS : HISTORY_DAYS;
  const last = keyStart(cellKey(now, tz, unit), tz);
  const first = Math.min(last, Math.max(keyStart(cellKey(created, tz, unit), tz), last - (max - 1) * step));
  const keys: string[] = [];
  // Days step by calendar day in the viewer's zone; it has no daylight saving in its offset.
  for (let t = first; t <= last; t += step) keys.push(cellKey(t, tz, unit));
  return { unit, keys };
}

function cellState(c: Counts): ScoutHistoryState {
  if (c.alerts || c.regressed) return "problem";
  if (c.decisions || c.failed) return "needed";
  if (c.runs) return "healthy";
  return "idle";
}

const emptyChecks = (): ScoutChecks => ({ ok: 0, breach: 0, unknown: 0, fresh: 0 });

function count(checks: ScoutChecks, status: string, n: number): void {
  if (status === "ok") checks.ok += n;
  else if (status === "breach") checks.breach += n;
  else if (status === "unknown") checks.unknown += n;
  else if (status === "new") checks.fresh += n;
}

/**
 * Each scout's history and its signals at a glance, in a few grouped
 * queries for all scouts at once. `tz` is the viewer's offset in minutes
 * east of UTC, so cells break at their hour and midnight.
 */
export async function scoutPulses(db: Kysely<Database>, tz: number, now = Date.now(), only?: string): Promise<ScoutPulse[]> {
  const mod = `${tz >= 0 ? "+" : ""}${tz} minutes`;
  let scoutQuery = db.selectFrom("scouts").select(["id", "name", "created_at"]).orderBy("name");
  if (only) scoutQuery = scoutQuery.where("id", "=", only);
  const scouts = await scoutQuery.execute();
  if (!scouts.length) return [];
  const ids = scouts.map((s) => s.id);
  const bySource = new Map(scouts.map((s) => [scoutSource(s.name), s.id]));
  const layout = new Map(scouts.map((s) => [s.id, historyCells(s.created_at, now, tz)]));
  const since = new Date(Math.min(...[...layout.values()].map((l) => keyStart(l.keys[0]!, tz)))).toISOString();

  // Grouped by local hour; each scout folds hours into its own cells.
  const runs = await sql<{ scout_id: string; hour: string; runs: number; failed: number }>`
    select scout_id, strftime('%Y-%m-%dT%H', coalesce(started_at, queued_at), ${mod}) as hour, count(*) as runs,
      sum(case when status in ('failed', 'interrupted') then 1 else 0 end) as failed
    from scout_runs
    where coalesce(started_at, queued_at) >= ${since} and status in ('succeeded', 'failed', 'interrupted')
    group by 1, 2`.execute(db);
  const decisions = await sql<{ source: string; hour: string; n: number }>`
    select source, strftime('%Y-%m-%dT%H', created_at, ${mod}) as hour, count(*) as n
    from decisions where source like 'scout:%' and created_at >= ${since}
    group by 1, 2`.execute(db);
  const regressed = await sql<{ scout_id: string; hour: string; n: number }>`
    select scout_id, strftime('%Y-%m-%dT%H', closed_at, ${mod}) as hour, count(*) as n
    from scout_watches where status = 'regressed' and closed_at >= ${since}
    group by 1, 2`.execute(db);
  // A firing entry folds in repeat reports up to last_at, so it covers each cell between.
  const firing = await sql<{ source: string; created_at: string; last_at: string }>`
    select a.source as source, e.created_at as created_at, e.last_at as last_at
    from alert_timeline_entries e join alerts a on a.id = e.alert_id
    where a.source like 'scout:%' and e.state = 'firing' and e.last_at >= ${since}`.execute(db);

  const table = new Map<string, Map<string, Counts>>();
  const cell = (scoutId: string | undefined, key: string) => {
    if (!scoutId) return null;
    const unit = layout.get(scoutId)!.unit;
    const k = unit === "hour" ? key : key.slice(0, 10);
    let row = table.get(scoutId);
    if (!row) table.set(scoutId, (row = new Map()));
    let c = row.get(k);
    if (!c) row.set(k, (c = { runs: 0, failed: 0, alerts: 0, decisions: 0, regressed: 0 }));
    return c;
  };
  for (const r of runs.rows) {
    const c = cell(r.scout_id, r.hour);
    if (c) {
      c.runs += Number(r.runs);
      c.failed += Number(r.failed);
    }
  }
  for (const r of decisions.rows) {
    const c = cell(bySource.get(r.source), r.hour);
    if (c) c.decisions += Number(r.n);
  }
  for (const r of regressed.rows) {
    const c = cell(r.scout_id, r.hour);
    if (c) c.regressed += Number(r.n);
  }
  for (const r of firing.rows) {
    const scoutId = bySource.get(r.source);
    if (!scoutId) continue;
    const { unit, keys } = layout.get(scoutId)!;
    const from = cellKey(r.created_at, tz, unit);
    const to = cellKey(r.last_at, tz, unit);
    for (const key of keys) if (key >= from && key <= to) cell(scoutId, key)!.alerts += 1;
  }

  const standing = await db
    .selectFrom("scout_signals")
    .select(["scout_id", "status", db.fn.countAll<number>().as("n")])
    .where("scout_id", "in", ids)
    .where("watch_id", "is", null)
    .groupBy(["scout_id", "status"])
    .execute();
  const open = await db
    .selectFrom("scout_watches")
    .select(["id", "scout_id", "key", "title", "status", "started_at", "closes_at"])
    .where("scout_id", "in", ids)
    .where("status", "in", [...SCOUT_WATCH_OPEN])
    .orderBy("created_at", "desc")
    .execute();
  const watchSignals = open.length
    ? await db
        .selectFrom("scout_signals")
        .select(["watch_id", "status", db.fn.countAll<number>().as("n")])
        .where("watch_id", "in", open.map((w) => w.id))
        .groupBy(["watch_id", "status"])
        .execute()
    : [];

  return scouts.map((s) => {
    const { unit, keys } = layout.get(s.id)!;
    const row = table.get(s.id);
    const cells = keys.map((key): ScoutHistoryCell => {
      const c = row?.get(key) ?? { runs: 0, failed: 0, alerts: 0, decisions: 0, regressed: 0 };
      return { start: new Date(keyStart(key, tz)).toISOString(), ...c, state: cellState(c) };
    });
    const ran = cells.filter((d) => d.runs > 0);
    const checks = emptyChecks();
    for (const r of standing) if (r.scout_id === s.id) count(checks, r.status, Number(r.n));
    const watches = open
      .filter((w) => w.scout_id === s.id)
      .map((w): ScoutWatchBrief => {
        const c = emptyChecks();
        for (const r of watchSignals) if (r.watch_id === w.id) count(c, r.status, Number(r.n));
        return { id: w.id, key: w.key, title: w.title, status: w.status as ScoutWatchBrief["status"], startedAt: w.started_at, closesAt: w.closes_at, checks: c };
      });
    return {
      scoutId: s.id,
      history: { unit, cells },
      healthyPercent: ran.length ? Math.round((ran.filter((d) => d.state === "healthy").length / ran.length) * 1000) / 10 : null,
      standing: checks,
      watches,
    };
  });
}

const BREACHING = { breach: 0, unknown: 1, ok: 2, new: 3, retired: 4 } as Record<string, number>;

/**
 * Up to `max` signals worth a chart: ones with numbers in the last day,
 * breaching first, then the most recently checked.
 */
export async function scoutCharts(
  db: Kysely<Database>,
  scoutId: string,
  signals: ScoutSignal[],
  watchKeys: Map<string, string>,
  opts: { now?: number; max?: number; only?: string[]; exclude?: string[] } = {},
): Promise<ScoutChart[]> {
  const since = new Date((opts.now ?? Date.now()) - DAY_MS).toISOString();
  const rows = await db
    .selectFrom("scout_observations")
    .select(["signal_id", "at", "num", "status"])
    .where("scout_id", "=", scoutId)
    .where("at", ">=", since)
    .where("num", "is not", null)
    .orderBy("at")
    .execute();
  const points = new Map<string, ScoutChart["points"]>();
  for (const r of rows) {
    const list = points.get(r.signal_id) ?? [];
    list.push({ at: r.at, num: r.num!, status: r.status });
    points.set(r.signal_id, list);
  }
  const chart = (signal: ScoutSignal): ScoutChart => ({
    signal,
    watchKey: signal.watchId ? (watchKeys.get(signal.watchId) ?? null) : null,
    points: points.get(signal.id) ?? [],
  });
  // Named signals keep their order and show even without points.
  if (opts.only) {
    const byId = new Map(signals.map((s) => [s.id, s]));
    return opts.only.flatMap((id) => (byId.has(id) ? [chart(byId.get(id)!)] : []));
  }
  const exclude = new Set(opts.exclude ?? []);
  return signals
    .filter((s) => s.status !== "retired" && !exclude.has(s.id) && (points.get(s.id)?.length ?? 0) >= 2)
    .sort((a, b) => (BREACHING[a.status] ?? 9) - (BREACHING[b.status] ?? 9) || (b.lastCheckedAt ?? "").localeCompare(a.lastCheckedAt ?? ""))
    .slice(0, opts.max ?? 2)
    .map(chart);
}
