import {
  type ListTasksInput,
  type StartTaskInput,
  type Task,
  type TaskDetail,
  type TaskEntry,
  type TaskLink,
  type TaskPhase,
  type TaskPhaseInput,
  type TaskPhaseStatus,
  type TaskStatus,
  taskStale,
  type UpdateTaskInput,
} from "@vector/shared";
import type { Kysely } from "kysely";
import type { Database, TaskEntryRow, TaskPhaseRow, TaskRow } from "../db/types.ts";
import { VectorError } from "../store.ts";

export interface TaskChangeEvent {
  type: "task.changed";
  taskId: string;
}

const MAX_LINKS = 60;

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function slug(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "phase";
}

function mapPhase(row: TaskPhaseRow): TaskPhase {
  return {
    key: row.key,
    title: row.title,
    description: row.description,
    status: row.status as TaskPhaseStatus,
    result: row.result,
    links: JSON.parse(row.links_json) as TaskLink[],
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function mapTask(row: TaskRow, phases: TaskPhase[]): Task {
  const base = {
    status: row.status as TaskStatus,
    updatedAt: row.updated_at,
    staleAfterHours: row.stale_after_hours,
    resumeAt: row.resume_at,
  };
  const current = phases.find((p) => p.status === "active") ?? phases.find((p) => p.status === "pending");
  return {
    ...base,
    id: row.id,
    key: row.key,
    title: row.title,
    goal: row.goal,
    bodyMd: row.body_md,
    statusNote: row.status_note,
    owner: row.owner,
    threadUrl: row.thread_url,
    links: JSON.parse(row.links_json) as TaskLink[],
    phases,
    phasesDone: phases.filter((p) => p.status === "done").length,
    phasesTotal: phases.length,
    currentPhase: current?.key ?? null,
    stale: taskStale(base),
    createdAt: row.created_at,
    closedAt: row.closed_at,
  };
}

function mapEntry(row: TaskEntryRow): TaskEntry {
  return {
    id: row.id,
    changes: JSON.parse(row.changes_json) as string[],
    note: row.note,
    by: row.by,
    createdAt: row.created_at,
  };
}

/** Adds links. A known URL keeps its place and takes the new label. */
function mergeLinks(current: TaskLink[], added: TaskLink[]): TaskLink[] {
  const byUrl = new Map(current.map((l) => [l.url, l]));
  for (const link of added) byUrl.set(link.url, link);
  if (byUrl.size > MAX_LINKS) throw new VectorError(`At most ${MAX_LINKS} links fit here`, "TOO_MANY_LINKS", 400);
  return [...byUrl.values()];
}

function newPhases(inputs: TaskPhaseInput[], taken: TaskPhase[]): TaskPhase[] {
  const keys = new Set(taken.map((p) => p.key));
  return inputs.map((input) => {
    const key = input.key ?? slug(input.title);
    if (keys.has(key)) throw new VectorError(`Phase key "${key}" is already used in this task`, "DUPLICATE_PHASE", 400);
    keys.add(key);
    return {
      key,
      title: input.title,
      description: input.description ?? "",
      status: "pending",
      result: null,
      links: [],
      startedAt: null,
      finishedAt: null,
    };
  });
}

/** "Ship it" and "Clean up": the names of unfinished phases, for an error. */
function names(phases: TaskPhase[]): string {
  return phases.map((p) => `"${p.title}"`).join(", ");
}

export class TaskStore {
  private readonly listeners = new Set<(event: TaskChangeEvent) => void>();

  constructor(private readonly db: Kysely<Database>) {}

  onChange(listener: (event: TaskChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(taskId: string): void {
    for (const listener of this.listeners) {
      try {
        listener({ type: "task.changed", taskId });
      } catch {
        // Isolate subscriber errors so persistence never fails
      }
    }
  }

  private async read(db: Kysely<Database>, ref: string): Promise<Task | null> {
    const row =
      (await db.selectFrom("tasks").selectAll().where("id", "=", ref).executeTakeFirst()) ??
      (await db.selectFrom("tasks").selectAll().where("key", "=", ref).executeTakeFirst());
    if (!row) return null;
    const phases = await db.selectFrom("task_phases").selectAll().where("task_id", "=", row.id).orderBy("position").execute();
    return mapTask(row, phases.map(mapPhase));
  }

  private async writePhases(db: Kysely<Database>, taskId: string, phases: TaskPhase[]): Promise<void> {
    await db.deleteFrom("task_phases").where("task_id", "=", taskId).execute();
    await db
      .insertInto("task_phases")
      .values(
        phases.map((p, position) => ({
          task_id: taskId,
          key: p.key,
          position,
          title: p.title,
          description: p.description,
          status: p.status,
          result: p.result,
          links_json: JSON.stringify(p.links),
          started_at: p.startedAt,
          finished_at: p.finishedAt,
        })),
      )
      .execute();
  }

  private async addEntry(
    db: Kysely<Database>,
    taskId: string,
    entry: { changes: string[]; note?: string; by?: string; at: string },
  ): Promise<void> {
    await db
      .insertInto("task_entries")
      .values({
        id: makeId("tev"),
        task_id: taskId,
        changes_json: JSON.stringify(entry.changes),
        note: entry.note ?? null,
        by: entry.by ?? null,
        created_at: entry.at,
      })
      .execute();
  }

  /** Starts a task. A key that exists returns that task unchanged, so a retry is safe. */
  async startTask(input: StartTaskInput): Promise<{ task: Task; created: boolean }> {
    const at = new Date().toISOString();
    const result = await this.db.transaction().execute(async (trx) => {
      const existing = await this.read(trx, input.key);
      if (existing) return { task: existing, created: false };
      const phases = newPhases(input.phases, []);
      phases[0]!.status = "active";
      phases[0]!.startedAt = at;
      const id = makeId("task");
      await trx
        .insertInto("tasks")
        .values({
          id,
          key: input.key,
          title: input.title,
          goal: input.goal,
          body_md: input.bodyMd ?? null,
          status: "in_progress",
          status_note: null,
          owner: input.owner,
          thread_url: input.threadUrl ?? null,
          links_json: JSON.stringify(mergeLinks([], input.links ?? [])),
          stale_after_hours: input.staleAfterHours,
          resume_at: null,
          created_at: at,
          updated_at: at,
          closed_at: null,
        })
        .execute();
      await this.writePhases(trx, id, phases);
      const planned = phases.length === 1 ? "1 phase" : `${phases.length} phases`;
      await this.addEntry(trx, id, { changes: [`Started with ${planned} planned`], by: input.by ?? input.owner, at });
      return { task: (await this.read(trx, id))!, created: true };
    });
    if (result.created) this.emit(result.task.id);
    return result;
  }

  /** Applies one report: phases, links and status together, or nothing. */
  async updateTask(ref: string, input: UpdateTaskInput): Promise<Task> {
    const at = new Date().toISOString();
    const updated = await this.db.transaction().execute(async (trx) => {
      const task = await this.read(trx, ref);
      if (!task) throw new VectorError(`Task not found: ${ref}`, "NOT_FOUND", 404);
      const changes: string[] = [];
      let phases = task.phases.map((p) => ({ ...p }));
      let worked = false;

      // The plan.
      for (const key of input.removePhases ?? []) {
        const phase = phases.find((p) => p.key === key);
        if (!phase) throw new VectorError(`No phase "${key}" in this task`, "PHASE_NOT_FOUND", 404);
        if (phase.status !== "pending") {
          throw new VectorError(`Phase "${phase.title}" has started, so it stays in the plan`, "PHASE_STARTED", 409);
        }
        if (!input.note) throw new VectorError("Removing a phase needs a note that says why", "NOTE_REQUIRED", 400);
        phases = phases.filter((p) => p !== phase);
        changes.push(`Removed phase "${phase.title}" from the plan`);
      }
      const added = newPhases(input.addPhases ?? [], phases);
      phases.push(...added);
      for (const p of added) changes.push(`Added phase "${p.title}"`);
      if (phases.length === 0) throw new VectorError("A task keeps at least one phase", "NO_PHASES", 400);
      if (phases.length > 60) throw new VectorError("A task has at most 60 phases", "TOO_MANY_PHASES", 400);

      // Phase progress.
      for (const patch of input.phases ?? []) {
        const phase = phases.find((p) => p.key === patch.key);
        if (!phase) {
          const known = phases.map((p) => p.key).join(", ");
          throw new VectorError(`No phase "${patch.key}" in this task. Its phases: ${known}`, "PHASE_NOT_FOUND", 404);
        }
        const before = phase.status;
        if (patch.title !== undefined && patch.title !== phase.title) {
          changes.push(`Renamed phase "${phase.title}" to "${patch.title}"`);
          phase.title = patch.title;
        }
        if (patch.description !== undefined && patch.description !== phase.description) {
          changes.push(`Changed the description of "${phase.title}"`);
          phase.description = patch.description;
        }
        if (patch.links?.length) {
          phase.links = mergeLinks(phase.links, patch.links);
          changes.push(`Linked ${patch.links.map((l) => l.label).join(", ")} to "${phase.title}"`);
        }
        const next = patch.status ?? before;
        if (patch.result !== undefined && patch.result !== phase.result) {
          phase.result = patch.result;
          if (next === before) changes.push(`Recorded progress on "${phase.title}"`);
        }
        if (next === before) continue;
        if (next === "done" && !phase.result) {
          throw new VectorError(`Phase "${phase.title}" needs a result that says what was done`, "RESULT_REQUIRED", 400);
        }
        if (before === "done" && !input.note) {
          throw new VectorError(`Reopening phase "${phase.title}" needs a note that says why`, "NOTE_REQUIRED", 400);
        }
        phase.status = next;
        phase.startedAt = next === "pending" ? null : (phase.startedAt ?? at);
        phase.finishedAt = next === "done" ? at : null;
        if (next !== "pending") worked = true;
        changes.push(
          next === "done"
            ? `Finished "${phase.title}"`
            : before === "done"
              ? `Reopened "${phase.title}"`
              : next === "active"
                ? `Started "${phase.title}"`
                : `Moved "${phase.title}" back to planned`,
        );
      }

      // The status. Completed always means every phase is done, and the reverse.
      const open = phases.filter((p) => p.status !== "done");
      let status = input.status ?? task.status;
      if (!input.status) {
        if (task.status === "stopped" && (worked || open.length === 0)) {
          throw new VectorError(
            `This task is stopped: ${task.statusNote}. To work on it again, set status "in_progress"`,
            "TASK_STOPPED",
            409,
          );
        }
        if (task.status === "completed" && open.length > 0) status = "in_progress";
        else if (task.status === "paused" && worked) status = "in_progress";
      }
      if (open.length === 0 && status === "in_progress") status = "completed";
      if (open.length === 0 && (status === "stopped" || status === "paused")) {
        throw new VectorError("Every phase is done, so the task is completed. Add a phase if work remains", "TASK_COMPLETE", 409);
      }
      if (status === "completed" && open.length > 0) {
        throw new VectorError(
          `${open.length} of ${phases.length} phases are not done: ${names(open)}. Finish them, or set status "stopped" with a note that says why`,
          "PHASES_OPEN",
          409,
        );
      }
      const statusChanged = status !== task.status;
      if (statusChanged && (status === "stopped" || status === "paused") && !input.note) {
        throw new VectorError(`Status "${status}" needs a note that says why`, "NOTE_REQUIRED", 400);
      }
      if (input.resumeAt && status !== "paused") {
        throw new VectorError("resumeAt applies only to a paused task", "NOT_PAUSED", 400);
      }
      const done = phases.length - open.length;
      if (statusChanged) {
        const from = task.status === "paused" || task.status === "stopped" ? "Resumed" : "Reopened";
        changes.push(
          status === "completed"
            ? `Completed with ${done} of ${phases.length} phases done`
            : status === "stopped"
              ? `Stopped with ${done} of ${phases.length} phases done`
              : status === "paused"
                ? "Paused"
                : from,
        );
      }

      // The rest.
      if (input.links?.length) changes.push(`Linked ${input.links.map((l) => l.label).join(", ")}`);
      if (input.owner && input.owner !== task.owner) changes.push(`Moved from ${task.owner} to ${input.owner}`);
      if (input.threadUrl !== undefined && input.threadUrl !== task.threadUrl) changes.push("Changed the thread");
      if (input.title && input.title !== task.title) changes.push(`Renamed from "${task.title}"`);
      if (input.goal && input.goal !== task.goal) changes.push("Changed the goal");
      if (input.bodyMd !== undefined && input.bodyMd !== task.bodyMd) changes.push("Changed the details");
      if (input.staleAfterHours && input.staleAfterHours !== task.staleAfterHours) {
        changes.push(`Expects an update every ${input.staleAfterHours} hours`);
      }
      if (input.resumeAt !== undefined && input.resumeAt !== task.resumeAt) {
        changes.push(input.resumeAt ? "Set a resume time" : "Cleared the resume time");
      }
      if (changes.length === 0 && !input.note) {
        throw new VectorError("Nothing to update. Send a note, a phase, a link or a status", "EMPTY_UPDATE", 400);
      }

      const held = status === "stopped" || status === "paused";
      await trx
        .updateTable("tasks")
        .set({
          title: input.title ?? task.title,
          goal: input.goal ?? task.goal,
          body_md: input.bodyMd ?? task.bodyMd,
          status,
          status_note: held ? (statusChanged || input.status ? (input.note ?? task.statusNote) : task.statusNote) : null,
          owner: input.owner ?? task.owner,
          thread_url: input.threadUrl === undefined ? task.threadUrl : input.threadUrl,
          links_json: JSON.stringify(mergeLinks(task.links, input.links ?? [])),
          stale_after_hours: input.staleAfterHours ?? task.staleAfterHours,
          resume_at: status === "paused" ? (input.resumeAt === undefined ? task.resumeAt : input.resumeAt) : null,
          updated_at: at,
          closed_at: status === "completed" || status === "stopped" ? (statusChanged ? at : task.closedAt) : null,
        })
        .where("id", "=", task.id)
        .execute();
      await this.writePhases(trx, task.id, phases);
      await this.addEntry(trx, task.id, { changes, note: input.note, by: input.by, at });
      return (await this.read(trx, task.id))!;
    });
    this.emit(updated.id);
    return updated;
  }

  async getTask(ref: string): Promise<TaskDetail> {
    const task = await this.read(this.db, ref);
    if (!task) throw new VectorError(`Task not found: ${ref}`, "NOT_FOUND", 404);
    const rows = await this.db
      .selectFrom("task_entries")
      .selectAll()
      .where("task_id", "=", task.id)
      .orderBy("seq", "desc")
      .execute();
    return { ...task, history: rows.map(mapEntry) };
  }

  /** Open tasks first, then the latest updates. `total` counts every match. */
  async listTasks(input: Partial<ListTasksInput> = {}): Promise<{ tasks: Task[]; total: number }> {
    let q = this.db.selectFrom("tasks").selectAll();
    if (input.status) q = q.where("status", "=", input.status);
    if (input.stale || input.open === true) q = q.where("status", "in", ["in_progress", "paused"]);
    if (input.open === false) q = q.where("status", "in", ["stopped", "completed"]);
    if (input.owner) q = q.where("owner", "=", input.owner);
    // Stored times are UTC, so compare in UTC.
    if (input.updatedBefore) q = q.where("updated_at", "<", new Date(input.updatedBefore).toISOString());
    if (input.search) {
      const term = `%${input.search}%`;
      q = q.where((eb) => eb.or([eb("title", "like", term), eb("goal", "like", term), eb("key", "like", term), eb("owner", "like", term)]));
    }
    let rows = await q.orderBy("updated_at", "desc").execute();
    const isOpen = (r: TaskRow) => r.status === "in_progress" || r.status === "paused";
    rows = [...rows.filter(isOpen), ...rows.filter((r) => !isOpen(r))];
    if (input.stale !== undefined) rows = rows.filter((r) => Boolean(mapTask(r, []).stale) === input.stale);
    const total = rows.length;
    rows = rows.slice(0, input.limit ?? 100);
    if (rows.length === 0) return { tasks: [], total };
    const phaseRows = await this.db
      .selectFrom("task_phases")
      .selectAll()
      .where("task_id", "in", rows.map((r) => r.id))
      .orderBy("position")
      .execute();
    const byTask = Map.groupBy(phaseRows, (p) => p.task_id);
    return { tasks: rows.map((r) => mapTask(r, (byTask.get(r.id) ?? []).map(mapPhase))), total };
  }
}
