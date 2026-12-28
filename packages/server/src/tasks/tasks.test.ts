import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { StartTaskInputSchema, taskStale, UpdateTaskInputSchema } from "@vector/shared";
import { createDatabase, type DbContext } from "../db/client.ts";
import { handleTaskApi } from "./http.ts";
import { callTaskTool } from "./mcp.ts";
import { TaskStore } from "./store.ts";

const HOUR = 3_600_000;

describe("tasks", () => {
  let ctx: DbContext;
  let tasks: TaskStore;

  beforeEach(async () => {
    ctx = await createDatabase(":memory:");
    tasks = new TaskStore(ctx.db);
  });
  afterEach(() => ctx.close());

  const start = (over: Record<string, unknown> = {}) =>
    tasks.startTask(
      StartTaskInputSchema.parse({
        key: "task:shop/search",
        title: "Move search",
        goal: "All reads use the new index",
        owner: "search-stream",
        phases: [{ title: "Build it" }, { title: "Switch reads" }, { key: "cleanup", title: "Delete the old index" }],
        ...over,
      }),
    );
  const update = (patch: Record<string, unknown>, ref = "task:shop/search") => tasks.updateTask(ref, UpdateTaskInputSchema.parse(patch));
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code: string }) => e.code);
  const done = (key: string) => ({ key, status: "done", result: `${key} is finished` });

  it("starts once per key, with the first phase active", async () => {
    const first = await start();
    expect(first.created).toBe(true);
    expect(first.task).toMatchObject({ status: "in_progress", currentPhase: "build-it", phasesDone: 0, phasesTotal: 3, stale: null });
    expect(first.task.phases.map((p) => p.status)).toEqual(["active", "pending", "pending"]);

    const again = await start({ title: "Another title", phases: [{ title: "Only one" }] });
    expect(again.created).toBe(false);
    expect(again.task).toEqual(first.task);
  });

  it("rejects phase progress in start_task instead of dropping it", () => {
    const input = { key: "a", title: "T", goal: "G", owner: "o", phases: [{ title: "P", status: "done" }] };
    expect(StartTaskInputSchema.safeParse(input).success).toBe(false);
  });

  it("completes only when every phase is done, each with a result", async () => {
    await start();
    expect(await code(update({ status: "completed" }))).toBe("PHASES_OPEN");
    expect(await code(update({ phases: [{ key: "build-it", status: "done" }] }))).toBe("RESULT_REQUIRED");
    expect(await code(update({ phases: [done("nope")] }))).toBe("PHASE_NOT_FOUND");

    const one = await update({ phases: [done("build-it")] });
    expect(one).toMatchObject({ status: "in_progress", currentPhase: "switch-reads", phasesDone: 1, closedAt: null });
    const all = await update({ phases: [done("switch-reads"), done("cleanup")] });
    expect(all).toMatchObject({ status: "completed", currentPhase: null, phasesDone: 3 });
    expect(all.closedAt).not.toBeNull();
    expect(await code(update({ status: "stopped", note: "x" }))).toBe("TASK_COMPLETE");

    // New work reopens it.
    expect((await update({ addPhases: [{ title: "Tell the team" }] })).status).toBe("in_progress");
  });

  it("applies a report completely or not at all", async () => {
    await start();
    expect(await code(update({ phases: [done("build-it")], status: "completed" }))).toBe("PHASES_OPEN");
    const task = await tasks.getTask("task:shop/search");
    expect(task.phasesDone).toBe(0);
    expect(task.history).toHaveLength(1);
  });

  it("stops at a phase with a reason, and work needs an explicit resume", async () => {
    await start();
    expect(await code(update({ status: "stopped" }))).toBe("NOTE_REQUIRED");
    const stopped = await update({ phases: [done("build-it")], status: "stopped", note: "Good enough" });
    expect(stopped).toMatchObject({ status: "stopped", statusNote: "Good enough", phasesDone: 1, phasesTotal: 3, stale: null });

    expect(await code(update({ phases: [{ key: "switch-reads", status: "active" }] }))).toBe("TASK_STOPPED");
    // A late link does not change the reason.
    expect((await update({ links: [{ label: "PR", url: "https://example.com/1" }], note: "For the record" })).statusNote).toBe("Good enough");
    expect(await update({ status: "in_progress" })).toMatchObject({ status: "in_progress", statusNote: null, closedAt: null });
  });

  it("keeps removed phases in the history and refuses to drop started ones", async () => {
    await start();
    expect(await code(update({ removePhases: ["cleanup"] }))).toBe("NOTE_REQUIRED");
    expect(await code(update({ removePhases: ["build-it"], note: "x" }))).toBe("PHASE_STARTED");
    expect((await update({ removePhases: ["cleanup"], note: "Another team does it" })).phasesTotal).toBe(2);
    const [latest] = (await tasks.getTask("task:shop/search")).history;
    expect(latest).toMatchObject({ changes: ['Removed phase "Delete the old index" from the plan'], note: "Another team does it" });
  });

  it("adds links by URL to the task and to a phase", async () => {
    await start({ links: [{ label: "Plan", url: "https://example.com/plan" }] });
    const task = await update({
      links: [
        { label: "Plan v2", url: "https://example.com/plan" },
        { label: "Thread", url: "t3-thread://v2/a/b" },
      ],
      phases: [{ key: "build-it", links: [{ label: "Decision", url: "vector://items/dec_1" }] }],
    });
    expect(task.links.map((l) => l.label)).toEqual(["Plan v2", "Thread"]);
    expect(task.phases[0]!.links).toHaveLength(1);
    expect(UpdateTaskInputSchema.safeParse({ links: [{ label: "Bad", url: "javascript:alert(1)" }] }).success).toBe(false);
    expect(await code(update({}))).toBe("EMPTY_UPDATE");
  });

  it("marks quiet and overdue tasks stale", async () => {
    const at = Date.parse("2026-12-01T00:00:00.000Z");
    const base = { updatedAt: new Date(at).toISOString(), staleAfterHours: 48, resumeAt: null };
    expect(taskStale({ ...base, status: "in_progress" }, at + 47 * HOUR)).toBeNull();
    expect(taskStale({ ...base, status: "in_progress" }, at + 48 * HOUR)?.reason).toBe("quiet");
    expect(taskStale({ ...base, status: "paused" }, at + 100 * HOUR)).toBeNull();
    expect(taskStale({ ...base, status: "paused" }, at + 7 * 24 * HOUR)?.reason).toBe("paused_long");
    const resumeAt = new Date(at + HOUR).toISOString();
    expect(taskStale({ ...base, resumeAt, status: "paused" }, at + 2 * HOUR)?.reason).toBe("resume_due");
    expect(taskStale({ ...base, status: "completed" }, at + 1000 * HOUR)).toBeNull();
    expect(taskStale({ ...base, status: "stopped" }, at + 1000 * HOUR)).toBeNull();
  });

  it("gives an audit short rows, filtered by owner, staleness and last update", async () => {
    await start();
    await start({ key: "b", owner: "web-stream" });
    const old = new Date(Date.now() - 72 * HOUR).toISOString();
    await ctx.db.updateTable("tasks").set({ updated_at: old }).where("key", "=", "b").execute();
    const list = async (args: Record<string, unknown>) =>
      (await callTaskTool(tasks, "http://v", "list_tasks", args)) as { tasks: Array<Record<string, unknown>>; total: number };

    const stale = await list({ stale: true });
    expect(stale.total).toBe(1);
    expect(stale.tasks[0]).toMatchObject({
      key: "b",
      owner: "web-stream",
      stale: { reason: "quiet" },
      updatedAt: old,
      staleAfterHours: 48,
      currentPhase: { key: "build-it", status: "active" },
    });
    expect(stale.tasks[0]).not.toHaveProperty("phases");
    expect((await list({ stale: false })).tasks.map((t) => t.key)).toEqual(["task:shop/search"]);
    expect((await list({ owner: "search-stream" })).total).toBe(1);
    // An offset time compares as an instant.
    const cut = new Date(Date.now() - 24 * HOUR + 5.5 * HOUR).toISOString().replace("Z", "+05:30");
    expect((await list({ updatedBefore: cut })).tasks.map((t) => t.key)).toEqual(["b"]);
    expect((await list({ limit: 1 })).total).toBe(2);
  });

  it("serves the same rules over HTTP, by URL-encoded key", async () => {
    const seen: string[] = [];
    tasks.onChange((e) => seen.push(e.taskId));
    const call = (method: string, path: string, body?: unknown) => {
      const url = new URL(`http://v${path}`);
      return handleTaskApi(tasks, new Request(url, { method, body: body ? JSON.stringify(body) : undefined }), url);
    };
    const input = { key: "a/b", title: "T", goal: "G", owner: "o", phases: [{ title: "P" }] };
    expect((await call("POST", "/api/tasks", input))?.status).toBe(201);
    expect((await call("POST", "/api/tasks", input))?.status).toBe(200);
    const res = await call("PATCH", `/api/tasks/${encodeURIComponent("a/b")}`, { phases: [{ key: "p", status: "done", result: "Shipped" }] });
    expect(((await res!.json()) as { task: { status: string } }).task.status).toBe("completed");
    expect(seen).toHaveLength(2);
    expect(await call("GET", "/api/items")).toBeNull();
  });
});
