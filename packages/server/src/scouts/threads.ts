import type { ScoutThread, ScoutThreadMessage, ScoutThreadMessageData, ScoutThreadRole } from "@vector/shared";
import { type Kysely, sql } from "kysely";
import type { Database, ScoutThreadRow } from "../db/types.ts";
import { VectorError } from "../store.ts";

function nowIso(): string {
  return new Date().toISOString();
}

/** Setup threads and their messages. */
export class ScoutThreadStore {
  constructor(private readonly db: Kysely<Database>) {}

  async createThread(scoutId: string | null): Promise<ScoutThread> {
    const now = nowIso();
    // The id doubles as the Claude session id, which must be a UUID.
    const id = crypto.randomUUID();
    await this.db
      .insertInto("scout_threads")
      .values({ id, scout_id: scoutId, status: "idle", session_started: 0, cost_usd: 0, created_at: now, updated_at: now })
      .execute();
    return this.getThread(id);
  }

  private async row(id: string): Promise<ScoutThreadRow & { scout_name: string | null }> {
    const row = await this.db
      .selectFrom("scout_threads")
      .leftJoin("scouts", "scouts.id", "scout_threads.scout_id")
      .selectAll("scout_threads")
      .select("scouts.name as scout_name")
      .where("scout_threads.id", "=", id)
      .executeTakeFirst();
    if (!row) throw new VectorError(`Thread not found: ${id}`, "NOT_FOUND", 404);
    return row;
  }

  async getThread(id: string): Promise<ScoutThread> {
    const row = await this.row(id);
    const messages = await this.db
      .selectFrom("scout_thread_messages")
      .selectAll()
      .where("thread_id", "=", id)
      .orderBy("seq")
      .execute();
    return {
      id: row.id,
      scoutId: row.scout_id,
      scoutName: row.scout_name,
      status: row.status === "running" ? "running" : "idle",
      costUsd: row.cost_usd,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messages: messages.map(
        (m): ScoutThreadMessage => ({
          seq: m.seq,
          role: m.role as ScoutThreadRole,
          text: m.text,
          data: m.data_json ? (JSON.parse(m.data_json) as ScoutThreadMessageData) : null,
          createdAt: m.created_at,
        }),
      ),
    };
  }

  /** The scout's most recent thread, if any. */
  async latestForScout(scoutId: string): Promise<ScoutThread | null> {
    const row = await this.db
      .selectFrom("scout_threads")
      .select("id")
      .where("scout_id", "=", scoutId)
      .orderBy("updated_at", "desc")
      .executeTakeFirst();
    return row ? this.getThread(row.id) : null;
  }

  async sessionStarted(id: string): Promise<boolean> {
    return (await this.row(id)).session_started === 1;
  }

  async markSessionStarted(id: string): Promise<void> {
    await this.db.updateTable("scout_threads").set({ session_started: 1 }).where("id", "=", id).execute();
  }

  async linkScout(id: string, scoutId: string): Promise<void> {
    await this.db.updateTable("scout_threads").set({ scout_id: scoutId, updated_at: nowIso() }).where("id", "=", id).execute();
  }

  async setStatus(id: string, status: "idle" | "running"): Promise<void> {
    await this.db.updateTable("scout_threads").set({ status, updated_at: nowIso() }).where("id", "=", id).execute();
  }

  async addCost(id: string, usd: number): Promise<void> {
    await this.db
      .updateTable("scout_threads")
      .set({ cost_usd: sql`cost_usd + ${usd}` })
      .where("id", "=", id)
      .execute();
  }

  async appendMessage(id: string, role: ScoutThreadRole, text: string, data?: ScoutThreadMessageData): Promise<void> {
    const now = nowIso();
    await this.db.transaction().execute(async (tx) => {
      const last = await tx
        .selectFrom("scout_thread_messages")
        .select((eb) => eb.fn.max("seq").as("seq"))
        .where("thread_id", "=", id)
        .executeTakeFirst();
      const seq = (last?.seq ?? 0) + 1;
      await tx.insertInto("scout_thread_messages").values({ thread_id: id, seq, role, text, data_json: data ? JSON.stringify(data) : null, created_at: now }).execute();
      await tx.updateTable("scout_threads").set({ updated_at: now }).where("id", "=", id).execute();
    });
  }

  /** After a restart, no turn is running. Returns the threads that were. */
  async interruptRunning(): Promise<string[]> {
    const rows = await this.db.selectFrom("scout_threads").select("id").where("status", "=", "running").execute();
    for (const { id } of rows) {
      await this.appendMessage(id, "error", "Vector stopped during this turn. Send a message to carry on.");
      await this.setStatus(id, "idle");
    }
    return rows.map((r) => r.id);
  }
}
