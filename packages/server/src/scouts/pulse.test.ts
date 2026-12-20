import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { notebookSignalIds, RecordAlertInputSchema, RecordDecisionInputSchema, ScoutInputSchema } from "@vector/shared";
import { createDatabase, type DbContext } from "../db/client.ts";
import { VectorStore } from "../store.ts";
import { historyCells, scoutCharts, scoutPulses } from "./pulse.ts";
import { ScoutStore } from "./store.ts";

const IST = 330;
/** 2026-12-19 12:00 IST. */
const NOW = Date.parse("2026-12-19T06:30:00Z");
const at = (iso: string) => new Date(Date.parse(iso)).toISOString();

describe("scout pulses", () => {
  let ctx: DbContext;
  let store: VectorStore;
  let scouts: ScoutStore;

  beforeEach(async () => {
    ctx = await createDatabase(":memory:");
    store = new VectorStore(ctx.db);
    scouts = new ScoutStore(ctx.db);
  });
  afterEach(async () => ctx.close());

  async function run(scoutId: string, when: string, status: "succeeded" | "failed") {
    const r = await scouts.createRun(scoutId, { kind: "interval", detail: {} });
    await ctx.db.updateTable("scout_runs").set({ status, queued_at: at(when), started_at: at(when), finished_at: at(when) }).where("id", "=", r.id).execute();
  }

  test("history covers only the time the scout existed: hours while young, then days up to 30", () => {
    // Created 10:40 IST: hours 10, 11 and 12 IST.
    expect(historyCells("2026-12-19T05:10:00Z", NOW, IST)).toEqual({ unit: "hour", keys: ["2026-12-19T10", "2026-12-19T11", "2026-12-19T12"] });
    // 30 hours old: the last 24 hours.
    const day = historyCells("2026-12-18T00:30:00Z", NOW, IST);
    expect(day.unit).toBe("hour");
    expect(day.keys).toHaveLength(24);
    expect(day.keys.at(-1)).toBe("2026-12-19T12");
    // Three days old: a day for each day since it was created, at the viewer's midnight.
    expect(historyCells("2026-12-16T04:00:00Z", NOW, IST)).toEqual({ unit: "day", keys: ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"] });
    const old = historyCells("2026-10-01T00:00:00Z", NOW, IST);
    expect(old.keys).toHaveLength(30);
    expect(old.keys[0]).toBe("2026-11-20");
  });

  test("a young scout's cells are hours", async () => {
    const scout = await scouts.createScout(ScoutInputSchema.parse({ name: "young", title: "Young", instructions: "x" }));
    await ctx.db.updateTable("scouts").set({ created_at: at("2026-12-19T03:00:00Z") }).where("id", "=", scout.id).execute();
    await run(scout.id, "2026-12-19T04:00:00Z", "succeeded");
    const [pulse] = await scoutPulses(ctx.db, IST, NOW, scout.id);
    expect(pulse!.history.unit).toBe("hour");
    expect(pulse!.history.cells.map((c) => c.state)).toEqual(["idle", "healthy", "idle", "idle", "idle"]);
    expect(pulse!.history.cells[0]!.start).toBe("2026-12-19T02:30:00.000Z");
    expect(pulse!.healthyPercent).toBe(100);
  });

  test("each day takes its worst state: problem, then needed, then healthy, then idle", async () => {
    const scout = await scouts.createScout(ScoutInputSchema.parse({ name: "rel", title: "Releases", instructions: "x" }));
    await ctx.db.updateTable("scouts").set({ created_at: at("2026-12-10T00:00:00Z") }).where("id", "=", scout.id).execute();
    // 12-15 IST: healthy. 23:30 UTC on 12-15 is 05:00 IST on 12-16, so that run lands on 12-16.
    await run(scout.id, "2026-12-15T04:00:00Z", "succeeded");
    await run(scout.id, "2026-12-15T23:30:00Z", "failed");
    // 12-17: a decision. 12-18: a regressed watch. 12-19: an alert that keeps firing.
    await run(scout.id, "2026-12-17T04:00:00Z", "succeeded");
    const { item: decision } = await store.recordDecision(RecordDecisionInputSchema.parse({ title: "Roll back?", summary: "s", source: "scout:rel" }));
    await ctx.db.updateTable("decisions").set({ created_at: at("2026-12-17T05:00:00Z") }).where("id", "=", decision.id).execute();
    await run(scout.id, "2026-12-18T04:00:00Z", "succeeded");
    const { watch } = await scouts.watches.openWatch(scout.id, { key: "pr:o/r#1", start: true }, { kind: "run" });
    await scouts.watches.closeWatch(scout.id, { watch: watch.id, verdict: "regressed", summaryMd: "5xx up" });
    await ctx.db.updateTable("scout_watches").set({ closed_at: at("2026-12-18T05:00:00Z") }).where("id", "=", watch.id).execute();
    await run(scout.id, "2026-12-19T04:00:00Z", "succeeded");
    await store.recordAlert(RecordAlertInputSchema.parse({ title: "EU deploy failed", summary: "s", severity: "P1", source: "scout:rel", dedupeKey: "eu" }));

    // Another scout's alert does not break or colour this scout's pulse.
    await scouts.createScout(ScoutInputSchema.parse({ name: "other", title: "Other", instructions: "x" }));
    await store.recordAlert(RecordAlertInputSchema.parse({ title: "Other", summary: "s", severity: "P2", source: "scout:other", dedupeKey: "o" }));
    // Both alerts fire on 12-19, before NOW, whatever the clock says.
    await ctx.db.updateTable("alert_timeline_entries").set({ created_at: at("2026-12-19T05:00:00Z"), last_at: at("2026-12-19T05:00:00Z") }).execute();
    const [only] = await scoutPulses(ctx.db, IST, NOW, scout.id);
    expect(only!.history.cells.at(-1)!.alerts).toBe(1);

    const pulse = (await scoutPulses(ctx.db, IST, NOW)).find((p) => p.scoutId === scout.id);
    const localDay = (start: string) => new Date(Date.parse(start) + IST * 60_000).toISOString().slice(0, 10);
    const byDay = new Map(pulse!.history.cells.map((d) => [localDay(d.start), d]));
    expect(pulse!.history.unit).toBe("day");
    expect(pulse!.history.cells).toHaveLength(10);
    expect(byDay.has("2026-12-09")).toBe(false);
    expect(byDay.get("2026-12-12")!.state).toBe("idle");
    expect(byDay.get("2026-12-15")).toMatchObject({ state: "healthy", runs: 1 });
    expect(byDay.get("2026-12-16")).toMatchObject({ state: "needed", runs: 1, failed: 1 });
    expect(byDay.get("2026-12-17")).toMatchObject({ state: "needed", decisions: 1 });
    expect(byDay.get("2026-12-18")).toMatchObject({ state: "problem", regressed: 1 });
    expect(byDay.get("2026-12-19")).toMatchObject({ state: "problem", alerts: 1 });
    // One healthy day of five days that ran.
    expect(pulse!.healthyPercent).toBe(20);
  });

  test("standing and open-watch signals are counted, and charts take signals with numbers, breaching first", async () => {
    const scout = await scouts.createScout(ScoutInputSchema.parse({ name: "api", title: "API", instructions: "x" }));
    const by = { kind: "run" } as const;
    const { signal: errors } = await scouts.watches.upsertSignal(scout.id, null, { name: "Errors", unit: "%", limit: 1 }, by);
    const { signal: latency } = await scouts.watches.upsertSignal(scout.id, null, { name: "p95", unit: "ms" }, by);
    const { signal: flag } = await scouts.watches.upsertSignal(scout.id, null, { name: "Flag" }, by);
    const { watch } = await scouts.watches.openWatch(scout.id, { key: "pr:o/r#2", signals: [{ name: "New log line" }] }, by);
    await scouts.watches.recordChecks(scout.id, null, [
      { signalId: errors.id, status: "ok", value: "0.2%", number: 0.2 },
      { signalId: latency.id, status: "ok", value: "120 ms", number: 120 },
      { signalId: flag.id, status: "unknown" },
    ]);
    await scouts.watches.recordChecks(scout.id, null, [
      { signalId: errors.id, status: "breach", value: "2.4%", number: 2.4 },
      { signalId: latency.id, status: "ok", value: "130 ms", number: 130 },
    ]);
    const [pulse] = await scoutPulses(ctx.db, 0);
    expect(pulse!.standing).toEqual({ ok: 1, breach: 1, unknown: 1, fresh: 0 });
    expect(pulse!.watches).toEqual([expect.objectContaining({ key: "pr:o/r#2", status: "pending", checks: { ok: 0, breach: 0, unknown: 0, fresh: 1 } })]);

    const charts = await scoutCharts(ctx.db, scout.id, await scouts.watches.standingSignals(scout.id), new Map([[watch.id, watch.key]]));
    expect(charts.map((c) => c.signal.name)).toEqual(["Errors", "p95"]);
    expect(charts[0]!.signal).toMatchObject({ unit: "%", limit: 1 });
    expect(charts[0]!.points.map((p) => p.num)).toEqual([0.2, 2.4]);
    expect(charts[0]!.signal.lastNum).toBe(2.4);

    // The notebook names signals: they keep its order, show without points, and leave the default charts.
    const standing = await scouts.watches.standingSignals(scout.id);
    const keys = new Map([[watch.id, watch.key]]);
    const named = notebookSignalIds('```stats\n[]\n```\n\n```signals\n["' + flag.id + '","' + errors.id + '"]\n```');
    const notebook = await scoutCharts(ctx.db, scout.id, standing, keys, { only: named });
    expect(notebook.map((c) => [c.signal.name, c.points.length])).toEqual([
      ["Flag", 0],
      ["Errors", 2],
    ]);
    const rest = await scoutCharts(ctx.db, scout.id, standing, keys, { exclude: named });
    expect(rest.map((c) => c.signal.name)).toEqual(["p95"]);
  });
});
