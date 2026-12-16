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

    expect((await migrator.migrateToLatest()).error).toBeUndefined();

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
