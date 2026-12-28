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

const ITEM_COLUMNS = `
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'general',
  status TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'P2',
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  body_md TEXT,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  source TEXT,
  links_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL`;

const COMMON = `id, category, status, severity, title, summary, body_md, dedupe_key,
  occurrence_count, revision, source, links_json, metadata_json, created_at, updated_at, last_seen_at`;

/**
 * One table per kind: decisions, alerts and updates. Alerts get a timeline
 * with one entry for each report, edit and status change.
 * The read-only view all_items joins the three tables for lists and lookups.
 *
 * Alert identity becomes the dedupe key: earlier alerts that share a key
 * merge into the newest one, with their history.
 */
const migration003SplitTables: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);

    await run(`CREATE TABLE decisions (${ITEM_COLUMNS},
      dedupe_key TEXT,
      options_json TEXT NOT NULL DEFAULT '[]',
      multi_select INTEGER NOT NULL DEFAULT 0)`);
    await run(`CREATE INDEX idx_decisions_status ON decisions (status, updated_at)`);
    await run(`CREATE INDEX idx_decisions_dedupe_key ON decisions (dedupe_key)`);
    await run(`INSERT INTO decisions (${COMMON}, options_json, multi_select)
      SELECT ${COMMON}, options_json, multi_select FROM items WHERE kind = 'decision'`);

    await run(`CREATE TABLE updates (${ITEM_COLUMNS}, dedupe_key TEXT)`);
    await run(`CREATE INDEX idx_updates_status ON updates (status, updated_at)`);
    await run(`CREATE INDEX idx_updates_dedupe_key ON updates (dedupe_key)`);
    await run(`INSERT INTO updates (${COMMON}) SELECT ${COMMON} FROM items WHERE kind = 'update'`);

    // Alerts: one row per dedupe key. The newest alert for a key survives.
    await run(`UPDATE items SET dedupe_key = id WHERE kind = 'alert' AND dedupe_key IS NULL`);
    await run(`CREATE TEMP TABLE alert_merge AS
      SELECT a.id AS old_id, (
        SELECT b.id FROM items b
        WHERE b.kind = 'alert' AND b.dedupe_key = a.dedupe_key
        ORDER BY b.updated_at DESC, b.id DESC LIMIT 1
      ) AS new_id
      FROM items a WHERE a.kind = 'alert'`);
    await run(`CREATE TABLE alerts (${ITEM_COLUMNS},
      dedupe_key TEXT NOT NULL UNIQUE,
      fired_at TEXT NOT NULL,
      resolved_at TEXT)`);
    await run(`CREATE INDEX idx_alerts_status ON alerts (status, updated_at)`);
    await run(`INSERT INTO alerts (${COMMON}, fired_at, resolved_at)
      SELECT s.id, s.category, s.status, s.severity, s.title, s.summary, s.body_md, s.dedupe_key,
        (SELECT SUM(o.occurrence_count) FROM items o WHERE o.kind = 'alert' AND o.dedupe_key = s.dedupe_key),
        s.revision, s.source, s.links_json, s.metadata_json,
        (SELECT MIN(o.created_at) FROM items o WHERE o.kind = 'alert' AND o.dedupe_key = s.dedupe_key),
        s.updated_at, s.last_seen_at,
        s.created_at,
        CASE WHEN s.status = 'resolved' THEN s.updated_at END
      FROM items s WHERE s.kind = 'alert' AND s.id IN (SELECT new_id FROM alert_merge)`);

    // Rebuild the child tables without the foreign key to items, and point
    // merged alerts' rows at the surviving alert.
    const remap = `COALESCE((SELECT new_id FROM alert_merge WHERE old_id = item_id), item_id)`;
    await run(`CREATE TABLE resolutions_new (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      action TEXT NOT NULL,
      note TEXT,
      resolved_via TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      option_ids_json TEXT NOT NULL DEFAULT '[]',
      answer TEXT)`);
    await run(`INSERT INTO resolutions_new
      SELECT id, ${remap}, action, note, resolved_via, metadata_json, created_at, option_ids_json, answer
      FROM resolutions`);
    await run(`CREATE TABLE item_events_new (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL)`);
    await run(`INSERT INTO item_events_new
      SELECT id, ${remap}, event_type, message, payload_json, created_at FROM item_events`);
    await run(`DROP TABLE resolutions`);
    await run(`DROP TABLE item_events`);
    await run(`ALTER TABLE resolutions_new RENAME TO resolutions`);
    await run(`ALTER TABLE item_events_new RENAME TO item_events`);
    await run(`CREATE INDEX idx_resolutions_item_id ON resolutions (item_id, created_at)`);
    await run(`CREATE INDEX idx_item_events_item_id ON item_events (item_id, created_at)`);

    await run(`CREATE TABLE alert_timeline_entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      alert_id TEXT NOT NULL REFERENCES alerts (id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      actor TEXT NOT NULL,
      state TEXT,
      status TEXT NOT NULL,
      previous_status TEXT,
      severity TEXT NOT NULL,
      title TEXT,
      summary TEXT,
      body_md TEXT,
      links_json TEXT NOT NULL DEFAULT '[]',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      changes_json TEXT NOT NULL DEFAULT '[]',
      note TEXT,
      repeats INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_at TEXT NOT NULL)`);
    await run(`CREATE INDEX idx_alert_timeline_alert ON alert_timeline_entries (alert_id, seq)`);

    // Old alert events become timeline entries. They have no data snapshot.
    await run(`INSERT INTO alert_timeline_entries
        (id, alert_id, kind, actor, state, status, previous_status, severity, note, created_at, last_at)
      SELECT
        'ate_' || substr(e.id, 5),
        e.item_id,
        CASE WHEN e.event_type LIKE 'status.%' THEN 'status'
             WHEN e.event_type = 'item.updated' THEN 'edit'
             ELSE 'report' END,
        CASE WHEN e.event_type LIKE 'status.%' OR e.event_type = 'item.updated'
             THEN COALESCE(json_extract(e.payload_json, '$.resolvedVia'), 'ui')
             ELSE 'source' END,
        CASE e.event_type
             WHEN 'alert.created' THEN COALESCE(json_extract(e.payload_json, '$.state'), 'firing')
             WHEN 'alert.recurred' THEN 'firing'
             WHEN 'alert.resolved' THEN 'resolved' END,
        COALESCE(json_extract(e.payload_json, '$.status'), json_extract(e.payload_json, '$.state'),
          CASE e.event_type WHEN 'alert.resolved' THEN 'resolved' ELSE 'firing' END),
        CASE e.event_type
             WHEN 'alert.recurred' THEN 'firing'
             WHEN 'alert.resolved' THEN 'firing' END,
        COALESCE(json_extract(e.payload_json, '$.severity'), a.severity),
        (SELECT r.note FROM resolutions r
          WHERE r.item_id = e.item_id AND r.action = json_extract(e.payload_json, '$.status')
            AND abs(julianday(r.created_at) - julianday(e.created_at)) < 0.00002
          LIMIT 1),
        e.created_at,
        e.created_at
      FROM item_events e JOIN alerts a ON a.id = e.item_id
      ORDER BY e.created_at, e.id`);
    await run(`DELETE FROM item_events WHERE item_id IN (SELECT id FROM alerts)`);
    await run(`DROP TABLE alert_merge`);

    await run(`DROP TABLE items`);
    await run(`CREATE VIEW all_items AS
      SELECT ${COMMON}, 'decision' AS kind, options_json, multi_select FROM decisions
      UNION ALL
      SELECT ${COMMON}, 'alert' AS kind, '[]' AS options_json, 0 AS multi_select FROM alerts
      UNION ALL
      SELECT ${COMMON}, 'update' AS kind, '[]' AS options_json, 0 AS multi_select FROM updates`);
  },
};

/**
 * Scouts: monitoring agents with a notebook, a JSON state and triggers.
 * Each run keeps its trigger, outcome and activity log. Every notebook
 * change keeps a revision.
 */
const migration004Scouts: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`CREATE TABLE scouts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL,
      model TEXT NOT NULL,
      effort TEXT,
      max_turns INTEGER NOT NULL,
      max_budget_usd REAL,
      timeout_minutes INTEGER NOT NULL,
      cwd TEXT,
      mcp_servers_json TEXT NOT NULL DEFAULT '{}',
      triggers_json TEXT NOT NULL DEFAULT '[]',
      webhooks_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 0,
      state_json TEXT NOT NULL DEFAULT '{}',
      notebook_md TEXT NOT NULL DEFAULT '',
      notebook_revision INTEGER NOT NULL DEFAULT 0,
      webhook_token TEXT NOT NULL,
      next_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL)`);

    await run(`CREATE TABLE scout_runs (
      id TEXT PRIMARY KEY,
      scout_id TEXT NOT NULL REFERENCES scouts (id) ON DELETE CASCADE,
      trigger_kind TEXT NOT NULL,
      trigger_detail_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT,
      num_turns INTEGER,
      cost_usd REAL,
      result_text TEXT,
      error TEXT,
      outputs_json TEXT NOT NULL DEFAULT '{}',
      log_json TEXT NOT NULL DEFAULT '[]')`);
    await run(`CREATE INDEX idx_scout_runs_scout ON scout_runs (scout_id, queued_at)`);
    await run(`CREATE INDEX idx_scout_runs_status ON scout_runs (status)`);

    await run(`CREATE TABLE scout_notebook_revisions (
      scout_id TEXT NOT NULL REFERENCES scouts (id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      body_md TEXT NOT NULL,
      run_id TEXT,
      note TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (scout_id, revision))`);
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("scout_notebook_revisions").ifExists().execute();
    await db.schema.dropTable("scout_runs").ifExists().execute();
    await db.schema.dropTable("scouts").ifExists().execute();
  },
};

const migration005ScoutThreads: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`CREATE TABLE scout_threads (
      id TEXT PRIMARY KEY,
      scout_id TEXT REFERENCES scouts (id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'idle',
      session_started INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL)`);
    await run(`CREATE INDEX idx_scout_threads_scout ON scout_threads (scout_id, updated_at)`);
    await run(`CREATE TABLE scout_thread_messages (
      thread_id TEXT NOT NULL REFERENCES scout_threads (id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, seq))`);
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("scout_thread_messages").ifExists().execute();
    await db.schema.dropTable("scout_threads").ifExists().execute();
  },
};

const migration006OptionalScoutLimits: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`CREATE TABLE scouts_new (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL,
      model TEXT NOT NULL,
      effort TEXT,
      max_turns INTEGER,
      max_budget_usd REAL,
      timeout_minutes INTEGER,
      cwd TEXT,
      mcp_servers_json TEXT NOT NULL DEFAULT '{}',
      triggers_json TEXT NOT NULL DEFAULT '[]',
      webhooks_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 0,
      state_json TEXT NOT NULL DEFAULT '{}',
      notebook_md TEXT NOT NULL DEFAULT '',
      notebook_revision INTEGER NOT NULL DEFAULT 0,
      webhook_token TEXT NOT NULL,
      next_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL)`);
    await run(`INSERT INTO scouts_new SELECT * FROM scouts`);
    await run(`DROP TABLE scouts`);
    await run(`ALTER TABLE scouts_new RENAME TO scouts`);
  },
};

const migration007ThreadMessageData: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(`ALTER TABLE scout_thread_messages ADD COLUMN data_json TEXT`).execute(db);
  },
};

const migration012ScoutEvents: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`CREATE TABLE scout_events (
      id TEXT PRIMARY KEY,
      scout_id TEXT NOT NULL REFERENCES scouts (id) ON DELETE CASCADE,
      run_id TEXT,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body_md TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`);
    await run(`CREATE INDEX idx_scout_events_scout ON scout_events (scout_id, created_at)`);
    await run(`ALTER TABLE scout_signals ADD COLUMN last_num REAL`);
  },
  async down(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_signals DROP COLUMN last_num`);
    await run(`DROP TABLE scout_events`);
  },
};

/**
 * Signals get a structured recipe (a script Vector runs, or exact MCP calls)
 * and a breach count. The old prose recipe stays as the request, so the
 * scout can rewrite it into a recipe.
 */
const migration013SignalRecipes: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_signals RENAME COLUMN how TO request`);
    await run(`ALTER TABLE scout_signals ADD COLUMN recipe_json TEXT`);
    await run(`ALTER TABLE scout_signals ADD COLUMN breach_after INTEGER NOT NULL DEFAULT 1`);
  },
  async down(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_signals DROP COLUMN breach_after`);
    await run(`ALTER TABLE scout_signals DROP COLUMN recipe_json`);
    await run(`ALTER TABLE scout_signals RENAME COLUMN request TO how`);
  },
};

const migration014AlertCloseReason: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`ALTER TABLE alert_timeline_entries ADD COLUMN reason TEXT`.execute(db);
    await sql`ALTER TABLE resolutions ADD COLUMN reason TEXT`.execute(db);
  },
  async down(db: Kysely<unknown>) {
    await sql`ALTER TABLE resolutions DROP COLUMN reason`.execute(db);
    await sql`ALTER TABLE alert_timeline_entries DROP COLUMN reason`.execute(db);
  },
};

const migration011SignalNumbers: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_signals ADD COLUMN unit TEXT`);
    await run(`ALTER TABLE scout_signals ADD COLUMN limit_value REAL`);
    await run(`ALTER TABLE scout_observations ADD COLUMN num REAL`);
  },
  async down(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_observations DROP COLUMN num`);
    await run(`ALTER TABLE scout_signals DROP COLUMN limit_value`);
    await run(`ALTER TABLE scout_signals DROP COLUMN unit`);
  },
};

const migration010WatchWakes: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_watches ADD COLUMN check_at TEXT`);
    await run(`ALTER TABLE scout_watches ADD COLUMN check_reason TEXT`);
    await run(`ALTER TABLE scout_watches ADD COLUMN wake_handled_at TEXT`);
  },
  async down(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_watches DROP COLUMN wake_handled_at`);
    await run(`ALTER TABLE scout_watches DROP COLUMN check_reason`);
    await run(`ALTER TABLE scout_watches DROP COLUMN check_at`);
  },
};

const migration009ScoutTiers: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scouts ADD COLUMN checker_model TEXT`);
    await run(`ALTER TABLE scout_runs ADD COLUMN tier TEXT`);
    await run(`ALTER TABLE scout_runs ADD COLUMN model TEXT`);
  },
  async down(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`ALTER TABLE scout_runs DROP COLUMN model`);
    await run(`ALTER TABLE scout_runs DROP COLUMN tier`);
    await run(`ALTER TABLE scouts DROP COLUMN checker_model`);
  },
};

const migration008ScoutWatches: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`CREATE TABLE scout_watches (
      id TEXT PRIMARY KEY,
      scout_id TEXT NOT NULL REFERENCES scouts (id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      details_md TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      window_minutes INTEGER NOT NULL,
      started_at TEXT,
      closes_at TEXT,
      closed_at TEXT,
      verdict_md TEXT,
      created_by_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (scout_id, key))`);
    await run(`CREATE INDEX idx_scout_watches_status ON scout_watches (scout_id, status)`);

    await run(`CREATE TABLE scout_signals (
      id TEXT PRIMARY KEY,
      scout_id TEXT NOT NULL REFERENCES scouts (id) ON DELETE CASCADE,
      watch_id TEXT REFERENCES scout_watches (id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      how TEXT NOT NULL DEFAULT '',
      expect TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      last_value TEXT,
      last_note TEXT,
      last_checked_at TEXT,
      requested_by_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL)`);
    // A standing signal has no watch; its key is unique among the scout's standing signals.
    await run(`CREATE UNIQUE INDEX idx_scout_signals_key ON scout_signals (scout_id, COALESCE(watch_id, ''), key)`);

    await run(`CREATE TABLE scout_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      signal_id TEXT NOT NULL REFERENCES scout_signals (id) ON DELETE CASCADE,
      scout_id TEXT NOT NULL REFERENCES scouts (id) ON DELETE CASCADE,
      run_id TEXT,
      at TEXT NOT NULL,
      status TEXT NOT NULL,
      value TEXT,
      note TEXT)`);
    await run(`CREATE INDEX idx_scout_observations_signal ON scout_observations (signal_id, at)`);

    await run(`CREATE TABLE scout_memories (
      scout_id TEXT NOT NULL REFERENCES scouts (id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'scout',
      body TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (scout_id, key))`);
  },

  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("scout_memories").ifExists().execute();
    await db.schema.dropTable("scout_observations").ifExists().execute();
    await db.schema.dropTable("scout_signals").ifExists().execute();
    await db.schema.dropTable("scout_watches").ifExists().execute();
  },
};

const migration015Tasks: Migration = {
  async up(db: Kysely<unknown>) {
    const run = (q: string) => sql.raw(q).execute(db);
    await run(`CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      body_md TEXT,
      status TEXT NOT NULL,
      status_note TEXT,
      owner TEXT NOT NULL,
      thread_url TEXT,
      links_json TEXT NOT NULL DEFAULT '[]',
      stale_after_hours INTEGER NOT NULL,
      resume_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT)`);
    await run(`CREATE INDEX idx_tasks_status ON tasks (status, updated_at)`);
    await run(`CREATE TABLE task_phases (
      task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      result TEXT,
      links_json TEXT NOT NULL DEFAULT '[]',
      started_at TEXT,
      finished_at TEXT,
      PRIMARY KEY (task_id, key))`);
    await run(`CREATE TABLE task_entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
      changes_json TEXT NOT NULL,
      note TEXT,
      by TEXT,
      created_at TEXT NOT NULL)`);
    await run(`CREATE INDEX idx_task_entries_task ON task_entries (task_id, seq)`);
  },
  async down(db: Kysely<unknown>) {
    await db.schema.dropTable("task_entries").ifExists().execute();
    await db.schema.dropTable("task_phases").ifExists().execute();
    await db.schema.dropTable("tasks").ifExists().execute();
  },
};

export const vectorMigrationProvider: MigrationProvider = {
  async getMigrations() {
    return {
      "001_initial": migration001Initial,
      "002_flexible_answers": migration002FlexibleAnswers,
      "003_split_tables": migration003SplitTables,
      "004_scouts": migration004Scouts,
      "005_scout_threads": migration005ScoutThreads,
      "006_optional_scout_limits": migration006OptionalScoutLimits,
      "007_thread_message_data": migration007ThreadMessageData,
      "008_scout_watches": migration008ScoutWatches,
      "009_scout_tiers": migration009ScoutTiers,
      "010_watch_wakes": migration010WatchWakes,
      "011_signal_numbers": migration011SignalNumbers,
      "012_scout_events": migration012ScoutEvents,
      "013_signal_recipes": migration013SignalRecipes,
      "014_alert_close_reason": migration014AlertCloseReason,
      "015_tasks": migration015Tasks,
    };
  },
};
