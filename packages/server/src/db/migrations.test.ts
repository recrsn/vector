import { Database as BunDatabase } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { Kysely, Migrator, sql } from "kysely";
import { BunSqliteDialect } from "kysely-bun-sqlite";
import { vectorMigrationProvider } from "./migrations.ts";

describe("migration 002_flexible_answers", () => {
  it("moves option answers to action and status 'answered' and keeps other answers", async () => {
    const db = new Kysely<any>({
      dialect: new BunSqliteDialect({ database: new BunDatabase(":memory:") }),
    });
    const migrator = new Migrator({ db, provider: vectorMigrationProvider });
    expect((await migrator.migrateTo("001_initial")).error).toBeUndefined();

    const ts = "2026-12-01T00:00:00.000Z";
    const item = (id: string, status: string) => ({
      id,
      kind: "decision",
      status,
      title: id,
      summary: id,
      options_json: JSON.stringify([{ id: "a", label: "A" }]),
      created_at: ts,
      updated_at: ts,
      last_seen_at: ts,
    });
    await db.insertInto("items").values([item("dec_opt", "approved"), item("dec_yes", "approved")]).execute();
    await db
      .insertInto("resolutions")
      .values([
        { id: "r1", item_id: "dec_opt", action: "custom", option_id: "a", resolved_via: "ui", created_at: ts },
        { id: "r2", item_id: "dec_yes", action: "approved", option_id: null, resolved_via: "ui", created_at: ts },
      ])
      .execute();

    expect((await migrator.migrateTo("002_flexible_answers")).error).toBeUndefined();

    const items = await db.selectFrom("items").select(["id", "status", "multi_select"]).orderBy("id").execute();
    expect(items).toEqual([
      { id: "dec_opt", status: "answered", multi_select: 0 },
      { id: "dec_yes", status: "approved", multi_select: 0 },
    ]);
    const res = await db
      .selectFrom("resolutions")
      .select(["id", "action", "option_ids_json", "answer"])
      .orderBy("id")
      .execute();
    expect(res).toEqual([
      { id: "r1", action: "answered", option_ids_json: '["a"]', answer: null },
      { id: "r2", action: "approved", option_ids_json: "[]", answer: null },
    ]);
    const cols = await sql<{ name: string }>`SELECT name FROM pragma_table_info('resolutions')`.execute(db);
    expect(cols.rows.map((c) => c.name)).not.toContain("option_id");

    await db.destroy();
  });
});

describe("migration 003_split_tables", () => {
  it("splits items by kind, merges alerts that share a key, and builds timelines", async () => {
    const db = new Kysely<any>({
      dialect: new BunSqliteDialect({ database: new BunDatabase(":memory:") }),
    });
    const migrator = new Migrator({ db, provider: vectorMigrationProvider });
    expect((await migrator.migrateTo("002_flexible_answers")).error).toBeUndefined();

    const at = (m: number) => `2026-12-01T00:0${m}:00.000Z`;
    const row = (id: string, kind: string, status: string, m: number, extra: Record<string, unknown> = {}) => ({
      id,
      kind,
      status,
      title: id,
      summary: id,
      severity: "P2",
      dedupe_key: null,
      occurrence_count: 1,
      options_json: "[]",
      multi_select: 0,
      created_at: at(m),
      updated_at: at(m),
      last_seen_at: at(m),
      ...extra,
    });
    await db
      .insertInto("items")
      .values([
        row("dec_1", "decision", "pending", 0, { options_json: '[{"id":"a","label":"A"}]', multi_select: 1 }),
        row("upd_1", "update", "open", 0),
        row("alt_old", "alert", "resolved", 1, { dedupe_key: "disk", occurrence_count: 2, severity: "P1" }),
        row("alt_new", "alert", "firing", 3, { dedupe_key: "disk", occurrence_count: 1, severity: "P0" }),
      ])
      .execute();
    await db
      .insertInto("resolutions")
      .values([{ id: "r1", item_id: "alt_old", action: "resolved", note: "fixed", resolved_via: "ui", created_at: at(2) }])
      .execute();
    await db
      .insertInto("item_events")
      .values([
        { id: "evt_a", item_id: "alt_old", event_type: "alert.created", message: "m", payload_json: '{"severity":"P1","state":"firing"}', created_at: at(1) },
        { id: "evt_b", item_id: "alt_old", event_type: "status.resolved", message: "m", payload_json: '{"status":"resolved","resolvedVia":"ui"}', created_at: at(2) },
        { id: "evt_c", item_id: "alt_new", event_type: "alert.created", message: "m", payload_json: '{"severity":"P0","state":"firing"}', created_at: at(3) },
        { id: "evt_d", item_id: "dec_1", event_type: "decision.created", message: "m", payload_json: "{}", created_at: at(0) },
      ])
      .execute();

    expect((await migrator.migrateToLatest()).error).toBeUndefined();

    const tables = await sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'items'`.execute(db);
    expect(tables.rows).toHaveLength(0);

    const decisions = await db.selectFrom("decisions").select(["id", "multi_select"]).execute();
    expect(decisions).toEqual([{ id: "dec_1", multi_select: 1 }]);
    expect(await db.selectFrom("updates").select("id").execute()).toEqual([{ id: "upd_1" }]);

    const alerts = await db
      .selectFrom("alerts")
      .select(["id", "status", "occurrence_count", "created_at", "fired_at", "resolved_at"])
      .execute();
    expect(alerts).toEqual([
      { id: "alt_new", status: "firing", occurrence_count: 3, created_at: at(1), fired_at: at(3), resolved_at: null },
    ]);

    const res = await db.selectFrom("resolutions").select(["id", "item_id"]).execute();
    expect(res).toEqual([{ id: "r1", item_id: "alt_new" }]);

    const timeline = await db
      .selectFrom("alert_timeline_entries")
      .select(["alert_id", "kind", "actor", "status", "previous_status", "note"])
      .orderBy("seq")
      .execute();
    expect(timeline).toEqual([
      { alert_id: "alt_new", kind: "report", actor: "source", status: "firing", previous_status: null, note: null },
      { alert_id: "alt_new", kind: "status", actor: "ui", status: "resolved", previous_status: null, note: "fixed" },
      { alert_id: "alt_new", kind: "report", actor: "source", status: "firing", previous_status: null, note: null },
    ]);

    const events = await db.selectFrom("item_events").select("item_id").execute();
    expect(events).toEqual([{ item_id: "dec_1" }]);

    const all = await db.selectFrom("all_items").select(["id", "kind"]).orderBy("id").execute();
    expect(all).toEqual([
      { id: "alt_new", kind: "alert" },
      { id: "dec_1", kind: "decision" },
      { id: "upd_1", kind: "update" },
    ]);

    await db.destroy();
  });
});
