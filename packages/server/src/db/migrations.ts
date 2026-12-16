import { type Kysely, type Migration, type MigrationProvider, sql } from "kysely";

const migration001Initial: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable("items")
      .ifNotExists()
      .addColumn("id", "text", (col) => col.primaryKey())
      .addColumn("kind", "text", (col) => col.notNull())
      .addColumn("category", "text", (col) => col.notNull().defaultTo("general"))
      .addColumn("status", "text", (col) => col.notNull())
      .addColumn("severity", "text", (col) => col.notNull().defaultTo("P2"))
      .addColumn("title", "text", (col) => col.notNull())
      .addColumn("summary", "text", (col) => col.notNull())
      .addColumn("body_md", "text")
      .addColumn("dedupe_key", "text")
      .addColumn("occurrence_count", "integer", (col) =>
        col.notNull().defaultTo(1),
      )
      .addColumn("revision", "integer", (col) => col.notNull().defaultTo(1))
      .addColumn("source", "text")
      .addColumn("links_json", "text", (col) => col.notNull().defaultTo("[]"))
      .addColumn("options_json", "text", (col) => col.notNull().defaultTo("[]"))
      .addColumn("metadata_json", "text", (col) =>
        col.notNull().defaultTo("{}"),
      )
      .addColumn("created_at", "text", (col) => col.notNull())
      .addColumn("updated_at", "text", (col) => col.notNull())
      .addColumn("last_seen_at", "text", (col) => col.notNull())
      .execute();

    await db.schema
      .createIndex("idx_items_kind_status")
      .ifNotExists()
      .on("items")
      .columns(["kind", "status", "updated_at"])
      .execute();

    await db.schema
      .createIndex("idx_items_dedupe_key")
      .ifNotExists()
      .on("items")
      .column("dedupe_key")
      .execute();

    await db.schema
      .createTable("resolutions")
      .ifNotExists()
      .addColumn("id", "text", (col) => col.primaryKey())
      .addColumn("item_id", "text", (col) =>
        col.notNull().references("items.id").onDelete("cascade"),
      )
      .addColumn("action", "text", (col) => col.notNull())
      .addColumn("option_id", "text")
      .addColumn("note", "text")
      .addColumn("resolved_via", "text", (col) => col.notNull())
      .addColumn("metadata_json", "text", (col) =>
        col.notNull().defaultTo("{}"),
      )
      .addColumn("created_at", "text", (col) => col.notNull())
      .execute();

    await db.schema
      .createIndex("idx_resolutions_item_id")
      .ifNotExists()
      .on("resolutions")
      .columns(["item_id", "created_at"])
      .execute();

    await db.schema
      .createTable("item_events")
      .ifNotExists()
      .addColumn("id", "text", (col) => col.primaryKey())
      .addColumn("item_id", "text", (col) =>
        col.notNull().references("items.id").onDelete("cascade"),
      )
      .addColumn("event_type", "text", (col) => col.notNull())
      .addColumn("message", "text", (col) => col.notNull())
      .addColumn("payload_json", "text", (col) => col.notNull().defaultTo("{}"))
      .addColumn("created_at", "text", (col) => col.notNull())
      .execute();

    await db.schema
      .createIndex("idx_item_events_item_id")
      .ifNotExists()
      .on("item_events")
      .columns(["item_id", "created_at"])
      .execute();

    await db.schema
      .createTable("mcp_events")
      .ifNotExists()
      .addColumn("cursor", "integer", (col) => col.primaryKey().autoIncrement())
      .addColumn("event_type", "text", (col) => col.notNull())
      .addColumn("item_id", "text", (col) => col.notNull())
      .addColumn("source", "text")
      .addColumn("category", "text")
      .addColumn("payload_json", "text", (col) => col.notNull())
      .addColumn("created_at", "text", (col) => col.notNull())
      .execute();

    await db.schema
      .createIndex("idx_mcp_events_type_cursor")
      .ifNotExists()
      .on("mcp_events")
      .columns(["event_type", "cursor"])
      .execute();

    await db.schema
      .createTable("mcp_subscriptions")
      .ifNotExists()
      .addColumn("id", "text", (col) => col.primaryKey())
      .addColumn("event_type", "text", (col) => col.notNull())
      .addColumn("delivery_mode", "text", (col) => col.notNull())
      .addColumn("filter_json", "text", (col) => col.notNull().defaultTo("{}"))
      .addColumn("webhook_url", "text")
      .addColumn("webhook_secret", "text")
      .addColumn("session_id", "text")
      .addColumn("last_cursor", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("created_at", "text", (col) => col.notNull())
      .execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("mcp_subscriptions").ifExists().execute();
    await db.schema.dropTable("mcp_events").ifExists().execute();
    await db.schema.dropTable("item_events").ifExists().execute();
    await db.schema.dropTable("resolutions").ifExists().execute();
    await db.schema.dropTable("items").ifExists().execute();
  },
};

/**
 * Flexible answers: options may carry descriptions, a decision may allow
 * several choices, and every answer may hold free text.
 * Option answers move from action "custom" (status "approved") to
 * action and status "answered".
 */
const migration002FlexibleAnswers: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .alterTable("items")
      .addColumn("multi_select", "integer", (col) => col.notNull().defaultTo(0))
      .execute();
    await db.schema
      .alterTable("resolutions")
      .addColumn("option_ids_json", "text", (col) => col.notNull().defaultTo("[]"))
      .execute();
    await db.schema.alterTable("resolutions").addColumn("answer", "text").execute();

    await sql`UPDATE resolutions SET option_ids_json = json_array(option_id) WHERE option_id IS NOT NULL`.execute(db);
    await sql`UPDATE resolutions SET action = 'answered' WHERE action = 'custom'`.execute(db);
    await sql`
      UPDATE items SET status = 'answered'
      WHERE kind = 'decision' AND status = 'approved'
        AND (
          SELECT action FROM resolutions r
          WHERE r.item_id = items.id
          ORDER BY r.created_at DESC LIMIT 1
        ) = 'answered'
    `.execute(db);

    await db.schema.alterTable("resolutions").dropColumn("option_id").execute();
  },

  async down(db: Kysely<unknown>) {
    await db.schema.alterTable("resolutions").addColumn("option_id", "text").execute();
    await sql`UPDATE resolutions SET option_id = json_extract(option_ids_json, '$[0]')`.execute(db);
    await sql`UPDATE items SET status = 'approved' WHERE status = 'answered'`.execute(db);
    await sql`UPDATE resolutions SET action = 'custom' WHERE action = 'answered'`.execute(db);
    await db.schema.alterTable("resolutions").dropColumn("answer").execute();
    await db.schema.alterTable("resolutions").dropColumn("option_ids_json").execute();
    await db.schema.alterTable("items").dropColumn("multi_select").execute();
  },
};

export const vectorMigrationProvider: MigrationProvider = {
  async getMigrations() {
    return {
      "001_initial": migration001Initial,
      "002_flexible_answers": migration002FlexibleAnswers,
    };
  },
};
