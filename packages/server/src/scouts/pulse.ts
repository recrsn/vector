import {
  SCOUT_WATCH_OPEN,
  scoutSource,
  type ScoutChart,
  type ScoutChecks,
  type ScoutDay,
  type ScoutDayState,
  type ScoutPulse,
  type ScoutSignal,
  type ScoutWatchBrief,
} from "@vector/shared";
import { type Kysely, sql } from "kysely";
import type { Database } from "../db/types.ts";

const DAY_MS = 86_400_000;
export const HISTORY_DAYS = 30;

/** YYYY-MM-DD of an instant, in a zone `tz` minutes east of UTC. */
function localDay(at: string | number, tz: number): string {
  const ms = typeof at === "number" ? at : Date.parse(at);
  return new Date(ms + tz * 60_000).toISOString().slice(0, 10);
}

/** The last `days` local days, oldest first, and the instant the first one starts. */
export function dayRange(now: number, tz: number, days = HISTORY_DAYS): { days: string[]; since: string } {
  const today = localDay(now, tz);
  const first = Date.parse(`${today}T00:00:00Z`) - (days - 1) * DAY_MS;
  return {
    days: Array.from({ length: days }, (_, i) => new Date(first + i * DAY_MS).toISOString().slice(0, 10)),
    since: new Date(first - tz * 60_000).toISOString(),
  };
}

function dayState(d: Omit<ScoutDay, "state" | "day">, before: boolean): ScoutDayState {
  if (d.alerts || d.regressed) return "problem";
  if (d.decisions || d.failed) return "needed";
  if (d.runs) return "healthy";
  return before ? "before" : "idle";
}

const emptyChecks = (): ScoutChecks => ({ ok: 0, breach: 0, unknown: 0, fresh: 0 });

function count(checks: ScoutChecks, status: string, n: number): void {
  if (status === "ok") checks.ok += n;
  else if (status === "breach") checks.breach += n;
  else if (status === "unknown") checks.unknown += n;
  else if (status === "new") checks.fresh += n;
}

/**
 * Each scout's last 30 days and its signals at a glance, in a few grouped
 * queries for all scouts at once. `tz` is the viewer's offset in minutes
 * east of UTC, so days break at their midnight.
 */
export async function scoutPulses(db: Kysely<Database>, tz: number, now = Date.now(), only?: string): Promise<ScoutPulse[]> {
  const { days, since } = dayRange(now, tz);
  const mod = `${tz >= 0 ? "+" : ""}${tz} minutes`;
  let scoutQuery = db.selectFrom("scouts").select(["id", "name", "created_at"]).orderBy("name");
  if (only) scoutQuery = scoutQuery.where("id", "=", only);
  const scouts = await scoutQuery.execute();
  if (!scouts.length) return [];
  const ids = scouts.map((s) => s.id);
  const bySource = new Map(scouts.map((s) => [scoutSource(s.name), s.id]));

  const runs = await sql<{ scout_id: string; day: string; runs: number; failed: number }>`
    select scout_id, date(coalesce(started_at, queued_at), ${mod}) as day, count(*) as runs,
      sum(case when status in ('failed', 'interrupted') then 1 else 0 end) as failed
    from scout_runs
    where coalesce(started_at, queued_at) >= ${since} and status in ('succeeded', 'failed', 'interrupted')
    group by 1, 2`.execute(db);
  const decisions = await sql<{ source: string; day: string; n: number }>`
    select source, date(created_at, ${mod}) as day, count(*) as n
    from decisions where source like 'scout:%' and created_at >= ${since}
    group by 1, 2`.execute(db);
  const regressed = await sql<{ scout_id: string; day: string; n: number }>`
    select scout_id, date(closed_at, ${mod}) as day, count(*) as n
    from scout_watches where status = 'regressed' and closed_at >= ${since}
    group by 1, 2`.execute(db);
  // A firing entry folds in repeat reports up to last_at, so it covers each day between.
  const firing = await sql<{ source: string; created_at: string; last_at: string }>`
    select a.source as source, e.created_at as created_at, e.last_at as last_at
    from alert_timeline_entries e join alerts a on a.id = e.alert_id
    where a.source like 'scout:%' and e.state = 'firing' and e.last_at >= ${since}`.execute(db);

  const table = new Map<string, Map<string, Omit<ScoutDay, "state" | "day">>>();
  const cell = (scoutId: string | undefined, day: string) => {
    if (!scoutId) return null;
    let row = table.get(scoutId);
    if (!row) table.set(scoutId, (row = new Map()));
    let c = row.get(day);
    if (!c) row.set(day, (c = { runs: 0, failed: 0, alerts: 0, decisions: 0, regressed: 0 }));
    return c;
  };
  for (const r of runs.rows) {
    const c = cell(r.scout_id, r.day);
    if (c) {
      c.runs += Number(r.runs);
      c.failed += Number(r.failed);
    }
  }
  for (const r of decisions.rows) {
    const c = cell(bySource.get(r.source), r.day);
    if (c) c.decisions += Number(r.n);
  }
  for (const r of regressed.rows) {
    const c = cell(r.scout_id, r.day);
    if (c) c.regressed += Number(r.n);
  }
  for (const r of firing.rows) {
    const scoutId = bySource.get(r.source);
    if (!scoutId) continue;
    const from = localDay(r.created_at < since ? since : r.created_at, tz);
    const to = localDay(r.last_at, tz);
    for (const day of days) if (day >= from && day <= to) cell(scoutId, day)!.alerts += 1;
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
    const created = localDay(s.created_at, tz);
    const row = table.get(s.id);
    const history = days.map((day): ScoutDay => {
      const c = row?.get(day) ?? { runs: 0, failed: 0, alerts: 0, decisions: 0, regressed: 0 };
      return { day, ...c, state: dayState(c, day < created) };
    });
    const ran = history.filter((d) => d.runs > 0);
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
      history,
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
