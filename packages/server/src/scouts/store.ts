import {
  type Scout,
  type ScoutInput,
  type ScoutLogEntry,
  type ScoutNotebookRevision,
  type ScoutPatch,
  type ScoutRun,
  type ScoutRunDetail,
  type ScoutRunOutputs,
  type ScoutRunStatus,
  type ScoutRunTier,
  type ScoutRunTrigger,
  type ScoutStatus,
  type ScoutTriggerKind,
  type Severity,
  scoutSource,
} from "@vector/shared";
import { type Kysely, sql } from "kysely";
import type { Database, ScoutNotebookRevisionRow, ScoutRow, ScoutRunRow } from "../db/types.ts";
import { VectorError } from "../store.ts";
import { WatchStore } from "./watches.ts";

const SEVERITY_RANK: Record<Severity, number> = { P0: 0, P1: 1, P2: 2, info: 3 };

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

const EMPTY_OUTPUTS: ScoutRunOutputs = { itemIds: [], webhooksSent: 0, notebookRevisions: [] };

/** Runs that are not finished. */
export const ACTIVE_RUN_STATUSES: ScoutRunStatus[] = ["queued", "running"];

function mapRun(row: ScoutRunRow): ScoutRun {
  return {
    id: row.id,
    scoutId: row.scout_id,
    trigger: {
      kind: row.trigger_kind as ScoutTriggerKind,
      detail: parse(row.trigger_detail_json, {}),
    },
    status: row.status as ScoutRunStatus,
    tier: (row.tier as ScoutRunTier | null) ?? null,
    model: row.model,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    numTurns: row.num_turns,
    costUsd: row.cost_usd,
    resultText: row.result_text,
    error: row.error,
    outputs: { ...EMPTY_OUTPUTS, ...parse(row.outputs_json, {}) },
  };
}

function mapRevision(row: ScoutNotebookRevisionRow): ScoutNotebookRevision {
  return {
    scoutId: row.scout_id,
    revision: row.revision,
    bodyMd: row.body_md,
    runId: row.run_id,
    note: row.note,
    createdAt: row.created_at,
  };
}

export class ScoutStore {
  /** Watches, signals and memories of these scouts. */
  readonly watches: WatchStore;

  /** For read-only reports that span tables, such as the scouts overview. */
  get database(): Kysely<Database> {
    return this.db;
  }

  constructor(private readonly db: Kysely<Database>) {
    this.watches = new WatchStore(db);
  }

  private async mapScout(row: ScoutRow): Promise<Scout> {
    const last = await this.db
      .selectFrom("scout_runs")
      .select(["id", "status", "queued_at", "started_at", "finished_at"])
      .where("scout_id", "=", row.id)
      .orderBy("queued_at", "desc")
      .orderBy("id", "desc")
      .limit(1)
      .executeTakeFirst();
    const lastFinished = await this.db
      .selectFrom("scout_runs")
      .select(["id", "status", "finished_at", "result_text", "error"])
      .where("scout_id", "=", row.id)
      .where("status", "not in", ACTIVE_RUN_STATUSES)
      .orderBy("finished_at", "desc")
      .limit(1)
      .executeTakeFirst();
    const open = await this.db
      .selectFrom("alerts")
      .select(["status", "severity", "title", "updated_at"])
      .where("source", "=", scoutSource(row.name))
      .where("status", "in", ["firing", "acknowledged"])
      .execute();
    const watches = await this.watches.summary(row.id);
    const top = open.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.updated_at.localeCompare(a.updated_at))[0];
    const summary = (lastFinished?.error ?? lastFinished?.result_text ?? "").trim().split("\n")[0]!.slice(0, 200).replace(/:$/, "");
    let status: ScoutStatus = "idle";
    if (last?.status === "running") status = "running";
    else if (last?.status === "queued") status = "queued";
    return {
      id: row.id,
      name: row.name,
      title: row.title,
      description: row.description,
      instructions: row.instructions,
      model: row.model,
      checkerModel: row.checker_model,
      effort: (row.effort as Scout["effort"]) ?? null,
      maxTurns: row.max_turns,
      maxBudgetUsd: row.max_budget_usd,
      timeoutMinutes: row.timeout_minutes,
      cwd: row.cwd,
      mcpServers: parse(row.mcp_servers_json, {}),
      triggers: parse(row.triggers_json, []),
      webhooks: parse(row.webhooks_json, []),
      enabled: row.enabled === 1,
      status,
      state: parse(row.state_json, {}),
      notebookMd: row.notebook_md,
      notebookRevision: row.notebook_revision,
      webhookToken: row.webhook_token,
      lastRunId: lastFinished?.id ?? null,
      lastRunStatus: (lastFinished?.status as ScoutRunStatus | undefined) ?? null,
      lastRunAt: lastFinished?.finished_at ?? null,
      lastRunSummary: summary || null,
      alerts: {
        firing: open.filter((a) => a.status === "firing").length,
        acknowledged: open.filter((a) => a.status === "acknowledged").length,
        severity: top?.severity ?? null,
        title: top?.title ?? null,
      },
      nextRunAt: row.next_run_at,
      openWatches: watches.openWatches,
      nextWakeAt: watches.nextWakeAt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private async row(idOrName: string): Promise<ScoutRow> {
    const row = await this.db
      .selectFrom("scouts")
      .selectAll()
      .where((eb) => eb.or([eb("id", "=", idOrName), eb("name", "=", idOrName)]))
      .executeTakeFirst();
    if (!row) throw new VectorError(`Scout not found: ${idOrName}`, "NOT_FOUND", 404);
    return row;
  }

  async createScout(input: ScoutInput): Promise<Scout> {
    const existing = await this.db
      .selectFrom("scouts")
      .select("id")
      .where("name", "=", input.name)
      .executeTakeFirst();
    if (existing) throw new VectorError(`A scout named ${input.name} exists`, "SCOUT_EXISTS", 409);
    const now = nowIso();
    const id = makeId("sct");
    await this.db
      .insertInto("scouts")
      .values({
        id,
        name: input.name,
        title: input.title,
        description: input.description,
        instructions: input.instructions,
        model: input.model,
        checker_model: input.checkerModel ?? null,
        effort: input.effort ?? null,
        max_turns: input.maxTurns ?? null,
        max_budget_usd: input.maxBudgetUsd ?? null,
        timeout_minutes: input.timeoutMinutes ?? null,
        cwd: input.cwd ?? null,
        mcp_servers_json: JSON.stringify(input.mcpServers),
        triggers_json: JSON.stringify(input.triggers),
        webhooks_json: JSON.stringify(input.webhooks),
        enabled: input.enabled ? 1 : 0,
        state_json: "{}",
        notebook_md: "",
        notebook_revision: 0,
        webhook_token: crypto.randomUUID().replaceAll("-", ""),
        next_run_at: null,
        created_at: now,
        updated_at: now,
      })
      .execute();
    return this.getScout(id);
  }

  async updateScout(idOrName: string, patch: ScoutPatch): Promise<Scout> {
    const row = await this.row(idOrName);
    const values: Partial<ScoutRow> = { updated_at: nowIso() };
    if (patch.title !== undefined) values.title = patch.title;
    if (patch.description !== undefined) values.description = patch.description;
    if (patch.instructions !== undefined) values.instructions = patch.instructions;
    if (patch.model !== undefined) values.model = patch.model;
    if ("checkerModel" in patch) values.checker_model = patch.checkerModel ?? null;
    if ("effort" in patch) values.effort = patch.effort ?? null;
    if ("maxTurns" in patch) values.max_turns = patch.maxTurns ?? null;
    if ("maxBudgetUsd" in patch) values.max_budget_usd = patch.maxBudgetUsd ?? null;
    if ("timeoutMinutes" in patch) values.timeout_minutes = patch.timeoutMinutes ?? null;
    if ("cwd" in patch) values.cwd = patch.cwd ?? null;
    if (patch.mcpServers !== undefined) values.mcp_servers_json = JSON.stringify(patch.mcpServers);
    if (patch.triggers !== undefined) values.triggers_json = JSON.stringify(patch.triggers);
    if (patch.webhooks !== undefined) values.webhooks_json = JSON.stringify(patch.webhooks);
    if (patch.enabled !== undefined) values.enabled = patch.enabled ? 1 : 0;
    await this.db.updateTable("scouts").set(values).where("id", "=", row.id).execute();
    return this.getScout(row.id);
  }

  async deleteScout(idOrName: string): Promise<void> {
    const row = await this.row(idOrName);
    await this.db.deleteFrom("scouts").where("id", "=", row.id).execute();
  }

  async getScout(idOrName: string): Promise<Scout> {
    return this.mapScout(await this.row(idOrName));
  }

  async findScout(idOrName: string): Promise<Scout | null> {
    try {
      return await this.getScout(idOrName);
    } catch (err) {
      if (err instanceof VectorError && err.code === "NOT_FOUND") return null;
      throw err;
    }
  }

  async listScouts(): Promise<Scout[]> {
    const rows = await this.db.selectFrom("scouts").selectAll().orderBy("name").execute();
    return Promise.all(rows.map((r) => this.mapScout(r)));
  }

  async setNextRunAt(scoutId: string, at: string | null): Promise<void> {
    await this.db.updateTable("scouts").set({ next_run_at: at }).where("id", "=", scoutId).execute();
  }

  async setState(idOrName: string, state: Record<string, unknown>): Promise<void> {
    const row = await this.row(idOrName);
    await this.db
      .updateTable("scouts")
      .set({ state_json: JSON.stringify(state), updated_at: nowIso() })
      .where("id", "=", row.id)
      .execute();
  }

  /** Replace the notebook and keep the new text as a revision. Returns the revision number. */
  async writeNotebook(
    idOrName: string,
    bodyMd: string,
    meta: { runId?: string | null; note?: string | null } = {},
  ): Promise<number> {
    const row = await this.row(idOrName);
    return this.db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom("scouts")
        .select(["notebook_revision", "notebook_md"])
        .where("id", "=", row.id)
        .executeTakeFirstOrThrow();
      if (current.notebook_md === bodyMd) return current.notebook_revision;
      const revision = current.notebook_revision + 1;
      const now = nowIso();
      await trx
        .updateTable("scouts")
        .set({ notebook_md: bodyMd, notebook_revision: revision, updated_at: now })
        .where("id", "=", row.id)
        .execute();
      await trx
        .insertInto("scout_notebook_revisions")
        .values({
          scout_id: row.id,
          revision,
          body_md: bodyMd,
          run_id: meta.runId ?? null,
          note: meta.note ?? null,
          created_at: now,
        })
        .execute();
      return revision;
    });
  }

  async listRevisions(scoutId: string, limit = 30): Promise<Omit<ScoutNotebookRevision, "bodyMd">[]> {
    const rows = await this.db
      .selectFrom("scout_notebook_revisions")
      .select(["scout_id", "revision", "run_id", "note", "created_at"])
      .where("scout_id", "=", scoutId)
      .orderBy("revision", "desc")
      .limit(limit)
      .execute();
    return rows.map((r) => ({
      scoutId: r.scout_id,
      revision: r.revision,
      runId: r.run_id,
      note: r.note,
      createdAt: r.created_at,
    }));
  }

  async getRevision(scoutId: string, revision: number): Promise<ScoutNotebookRevision | null> {
    const row = await this.db
      .selectFrom("scout_notebook_revisions")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .where("revision", "=", revision)
      .executeTakeFirst();
    return row ? mapRevision(row) : null;
  }

  async createRun(scoutId: string, trigger: ScoutRunTrigger): Promise<ScoutRun> {
    const id = makeId("run");
    await this.db
      .insertInto("scout_runs")
      .values({
        id,
        scout_id: scoutId,
        trigger_kind: trigger.kind,
        trigger_detail_json: JSON.stringify(trigger.detail),
        status: "queued",
        tier: null,
        model: null,
        queued_at: nowIso(),
        started_at: null,
        finished_at: null,
        num_turns: null,
        cost_usd: null,
        result_text: null,
        error: null,
        outputs_json: JSON.stringify(EMPTY_OUTPUTS),
        log_json: "[]",
      })
      .execute();
    return this.getRun(id);
  }

  async updateRun(
    runId: string,
    patch: Partial<{
      status: ScoutRunStatus;
      tier: ScoutRunTier;
      model: string | null;
      startedAt: string;
      finishedAt: string;
      numTurns: number | null;
      costUsd: number | null;
      resultText: string | null;
      error: string | null;
      outputs: ScoutRunOutputs;
      log: ScoutLogEntry[];
    }>,
  ): Promise<void> {
    const values: Partial<ScoutRunRow> = {};
    if (patch.status !== undefined) values.status = patch.status;
    if (patch.tier !== undefined) values.tier = patch.tier;
    if (patch.model !== undefined) values.model = patch.model;
    if (patch.startedAt !== undefined) values.started_at = patch.startedAt;
    if (patch.finishedAt !== undefined) values.finished_at = patch.finishedAt;
    if (patch.numTurns !== undefined) values.num_turns = patch.numTurns;
    if (patch.costUsd !== undefined) values.cost_usd = patch.costUsd;
    if (patch.resultText !== undefined) values.result_text = patch.resultText;
    if (patch.error !== undefined) values.error = patch.error;
    if (patch.outputs !== undefined) values.outputs_json = JSON.stringify(patch.outputs);
    if (patch.log !== undefined) values.log_json = JSON.stringify(patch.log);
    if (Object.keys(values).length === 0) return;
    await this.db.updateTable("scout_runs").set(values).where("id", "=", runId).execute();
  }

  async getRun(runId: string): Promise<ScoutRun> {
    const row = await this.db.selectFrom("scout_runs").selectAll().where("id", "=", runId).executeTakeFirst();
    if (!row) throw new VectorError(`Run not found: ${runId}`, "NOT_FOUND", 404);
    return mapRun(row);
  }

  async getRunDetail(runId: string): Promise<ScoutRunDetail> {
    const row = await this.db.selectFrom("scout_runs").selectAll().where("id", "=", runId).executeTakeFirst();
    if (!row) throw new VectorError(`Run not found: ${runId}`, "NOT_FOUND", 404);
    return { ...mapRun(row), log: parse(row.log_json, []) };
  }

  async listRuns(scoutId: string, limit = 20): Promise<ScoutRun[]> {
    const rows = await this.db
      .selectFrom("scout_runs")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .orderBy("queued_at", "desc")
      // Ids are random; rowid keeps runs queued in the same millisecond in order.
      .orderBy(sql`rowid`, "desc")
      .limit(limit)
      .execute();
    return rows.map(mapRun);
  }

  /** The last finished run before this one, of one tier when given, for the scout's run context. */
  async previousRun(scoutId: string, beforeRunId: string, tier?: ScoutRunTier): Promise<ScoutRun | null> {
    let q = this.db
      .selectFrom("scout_runs")
      .selectAll()
      .where("scout_id", "=", scoutId)
      .where("id", "!=", beforeRunId)
      .where("status", "not in", ACTIVE_RUN_STATUSES);
    // Runs from before tiers have none; they ran on the main model, as analysts do.
    if (tier) q = q.where((eb) => (tier === "analyst" ? eb.or([eb("tier", "=", tier), eb("tier", "is", null)]) : eb("tier", "=", tier)));
    const row = await q
      .orderBy("finished_at", "desc")
      // Runs can finish in the same millisecond; the later one was created later.
      .orderBy(sql`rowid`, "desc")
      .limit(1)
      .executeTakeFirst();
    return row ? mapRun(row) : null;
  }

  /** At boot, no run can still be going: mark leftovers as interrupted. */
  async interruptActiveRuns(): Promise<number> {
    const res = await this.db
      .updateTable("scout_runs")
      .set({ status: "interrupted", finished_at: nowIso(), error: "Vector stopped before the run finished." })
      .where("status", "in", ACTIVE_RUN_STATUSES)
      .executeTakeFirst();
    return Number(res.numUpdatedRows);
  }
}
