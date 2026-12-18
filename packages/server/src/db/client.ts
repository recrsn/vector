import { Database as BunDatabase } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Kysely, Migrator } from "kysely";
import { BunSqliteDialect } from "kysely-bun-sqlite";
import { vectorMigrationProvider } from "./migrations.ts";
import type { Database } from "./types.ts";

export interface DbContext {
  db: Kysely<Database>;
  sqlite: BunDatabase;
  close: () => Promise<void>;
}

export async function createDatabase(dbPath: string): Promise<DbContext> {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new BunDatabase(dbPath, { create: true });
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");

  const db = new Kysely<Database>({
    dialect: new BunSqliteDialect({ database: sqlite }),
  });

  const migrator = new Migrator({
    db,
    provider: vectorMigrationProvider,
  });

  const { error } = await migrator.migrateToLatest();
  if (error) {
    await db.destroy();
    throw error;
  }

  sqlite.exec("PRAGMA foreign_keys = ON;");

  return {
    db,
    sqlite,
    close: async () => {
      await db.destroy();
    },
  };
}
