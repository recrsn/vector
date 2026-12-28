import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ScoutInputSchema, type ScoutRequester } from "@vector/shared";
import { memoryPrompt, type RunScoutParams, type ScoutRunOutcome } from "@vector/scouts";
import { createDatabase, type DbContext } from "../db/client.ts";
import { createVectorApp } from "../http.ts";
import { VectorStore } from "../store.ts";
import { TaskStore } from "../tasks/store.ts";
import type { ScoutServices } from "./http.ts";
import { ScoutManager } from "./manager.ts";
import { SetupManager } from "./setup.ts";
import { ScoutStore } from "./store.ts";
import { ScoutThreadStore } from "./threads.ts";

const DONE: ScoutRunOutcome = { status: "succeeded", numTurns: 1, costUsd: 0, resultText: "ok", error: null };
const RUN: ScoutRequester = { kind: "run", runId: "run_1" };
const BOT: ScoutRequester = { kind: "agent", name: "release-bot" };
const PR = "pr:acme/shop#812";

describe("watches", () => {
  let ctx: DbContext;
  let scouts: ScoutStore;
  let manager: ScoutManager;
  let services: ScoutServices;
  let calls: Omit<RunScoutParams, "query">[];
  let scoutId: string;

  beforeEach(async () => {
    ctx = await createDatabase(":memory:");
    const store = new VectorStore(ctx.db);
    scouts = new ScoutStore(ctx.db);
    calls = [];
    manager = new ScoutManager(
      store,
      scouts,
      async (p) => {
        calls.push(p);
        return DONE;
      },
      { resolveClaude: () => "/usr/local/bin/claude", workDir: "/tmp/vector-scout-tests", tickMs: 60_000 },
    );
    await manager.start();
    const threads = new ScoutThreadStore(ctx.db);
    const setup = new SetupManager(store, scouts, threads, manager, async () => ({ ok: true, costUsd: 0, error: null }), {
      resolveClaude: () => null,
      workDir: "/tmp/vector-scout-tests",
    });
    services = { store: scouts, manager, threads, setup };
    scoutId = (await scouts.createScout(ScoutInputSchema.parse({ name: "release", title: "Release", instructions: "Verify releases." }))).id;
  });

  afterEach(async () => {
    await manager.close();
    await ctx.close();
  });

  test("a signal sent before the deploy waits on a pending watch that intake starts", async () => {
    const w = scouts.watches;
    const early = await w.openWatch(scoutId, { key: PR, title: "#812 Retry checkout" }, BOT);
    await w.upsertSignal(scoutId, early.watch.id, { name: "Checkout 5xx rate", expect: "below 0.5%" }, BOT);
    expect(early.watch.status).toBe("pending");
    expect(early.watch.closesAt).toBeNull();

    // Intake sees the deploy and opens the same key with start: one watch, now watching.
    const intake = await w.openWatch(
      scoutId,
      { key: PR, start: true, windowMinutes: 60, signals: [{ name: "Order count", expect: "within 10% of last week" }] },
      RUN,
    );
    expect(intake.created).toBe(false);
    expect(intake.started).toBe(true);
    expect(intake.watch.id).toBe(early.watch.id);
    expect(intake.watch.status).toBe("watching");
    expect(intake.watch.title).toBe("#812 Retry checkout");
    expect(Date.parse(intake.watch.closesAt!) - Date.parse(intake.watch.startedAt!)).toBe(60 * 60_000);
    expect(intake.watch.signals.map((s) => [s.key, s.requestedBy.kind])).toEqual([
      ["checkout-5xx-rate", "agent"],
      ["order-count", "run"],
    ]);

    // A repeat intake keeps the running window.
    const again = await w.openWatch(scoutId, { key: PR, start: true }, RUN);
    expect(again.started).toBe(false);
    expect(again.watch.startedAt).toBe(intake.watch.startedAt);
    expect((await w.listWatches(scoutId)).length).toBe(1);
  });

  test("signals upsert by key; an agent cannot revive a retired one", async () => {
    const w = scouts.watches;
    const { watch } = await w.openWatch(scoutId, { key: PR }, BOT);
    const first = await w.upsertSignal(scoutId, PR, { name: "p99 latency", request: "query A" }, BOT);
    const second = await w.upsertSignal(scoutId, watch.id, { name: "p99 latency", request: "query B" }, RUN);
    expect(second.created).toBe(false);
    expect(second.signal.id).toBe(first.signal.id);
    expect(second.signal.request).toBe("query B");

    await w.retireSignal(scoutId, first.signal.id, "No metric for this service");
    expect((await w.upsertSignal(scoutId, PR, { name: "p99 latency" }, BOT)).signal.status).toBe("retired");
    expect((await w.upsertSignal(scoutId, PR, { name: "p99 latency" }, RUN)).signal.status).toBe("new");

    // A standing signal with the same key is a different signal.
    const standing = await w.upsertSignal(scoutId, null, { name: "p99 latency" }, { kind: "setup" });
    expect(standing.created).toBe(true);
    expect((await w.standingSignals(scoutId)).map((s) => s.id)).toEqual([standing.signal.id]);
  });

  test("checks save observations and are all-or-nothing", async () => {
    const w = scouts.watches;
    const { watch } = await w.openWatch(scoutId, { key: PR, start: true, signals: [{ name: "5xx" }, { name: "orders" }] }, RUN);
    const [a, b] = watch.signals;
    await expect(
      w.recordChecks(scoutId, "run_1", [
        { signalId: a!.id, status: "ok" },
        { signalId: "sig_missing", status: "ok" },
      ]),
    ).rejects.toThrow("sig_missing");
    expect((await w.getSignal(scoutId, a!.id)).status).toBe("new");

    await w.recordChecks(scoutId, "run_1", [
      { signalId: a!.id, status: "ok", value: "0.1%" },
      { signalId: b!.id, status: "breach", value: "-40%", note: "Orders fell" },
    ]);
    await w.recordChecks(scoutId, "run_2", [{ signalId: a!.id, status: "ok", value: "0.2%" }]);
    const read = await w.getWatch(scoutId, PR, 10);
    expect(read.signals.map((s) => [s.status, s.lastValue])).toEqual([
      ["ok", "0.2%"],
      ["breach", "-40%"],
    ]);
    expect(read.signals[0]!.observations!.map((o) => [o.value, o.runId])).toEqual([
      ["0.2%", "run_2"],
      ["0.1%", "run_1"],
    ]);

    await w.retireSignal(scoutId, b!.id, "gone");
    await expect(w.recordChecks(scoutId, "run_3", [{ signalId: b!.id, status: "ok" }])).rejects.toThrow("retired");
  });

  test("a verdict closes the watch once", async () => {
    const w = scouts.watches;
    await w.openWatch(scoutId, { key: PR, start: true }, RUN);
    const closed = await w.closeWatch(scoutId, { watch: PR, verdict: "verified", summaryMd: "All green for 2 h." });
    expect(closed.status).toBe("verified");
    expect(closed.closedAt).not.toBeNull();
    await expect(w.closeWatch(scoutId, { watch: PR, verdict: "regressed", summaryMd: "x" })).rejects.toThrow("already closed");
    expect(await w.listWatches(scoutId, { open: true })).toEqual([]);
    expect((await w.listWatches(scoutId)).map((x) => x.key)).toEqual([PR]);
  });

  test("memories upsert by key and search by text", async () => {
    const w = scouts.watches;
    await w.remember(scoutId, { key: "deploy-cursor", body: "v1" }, RUN);
    await w.remember(scoutId, { key: "deploy-cursor", body: "v2" }, { kind: "run", runId: "run_2" });
    await w.remember(scoutId, { key: "checkout-noise", scope: "service:checkout", body: "p99 noisy 18:00-20:00 IST" }, { kind: "setup" });
    const all = await w.listMemories(scoutId);
    expect(all.find((m) => m.key === "deploy-cursor")).toMatchObject({ body: "v2", scope: "scout", updatedBy: "run run_2" });
    expect((await w.listMemories(scoutId, { query: "noisy" })).map((m) => m.key)).toEqual(["checkout-noise"]);
    expect((await w.listMemories(scoutId, { scope: "service:checkout" })).length).toBe(1);
    expect(await w.forget(scoutId, "deploy-cursor")).toBe(true);
    expect(await w.forget(scoutId, "deploy-cursor")).toBe(false);
  });

  test("deleting the scout deletes its watches, signals, observations and memories", async () => {
    const w = scouts.watches;
    const { watch } = await w.openWatch(scoutId, { key: PR, start: true, signals: [{ name: "5xx" }] }, RUN);
    await w.recordChecks(scoutId, null, [{ signalId: watch.signals[0]!.id, status: "ok" }]);
    await w.remember(scoutId, { key: "k", body: "b" }, RUN);
    await scouts.deleteScout(scoutId);
    for (const table of ["scout_watches", "scout_signals", "scout_observations", "scout_memories"] as const) {
      expect(await ctx.db.selectFrom(table).selectAll().execute()).toEqual([]);
    }
  });

  test("track_signal over HTTP creates a pending watch, repeats idempotently and can wake the scout", async () => {
    const app = createVectorApp({ store: new VectorStore(ctx.db), tasks: new TaskStore(ctx.db), scouts: services, baseUrl: "http://x" });
    const post = (body: unknown) =>
      app.fetch(
        new Request("http://x/api/scouts/release/signals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      );
    const body = {
      watch: { key: PR, title: "#812 Retry checkout" },
      signal: { name: "Checkout 5xx rate", expect: "below 0.5%" },
      requestedBy: "release-bot",
    };
    const first = await post(body);
    expect(first.status).toBe(201);
    const created = (await first.json()) as { watch: { status: string; signals: { requestedBy: unknown }[] }; created: boolean };
    expect(created.watch.status).toBe("pending");
    expect(created.watch.signals[0]!.requestedBy).toEqual({ kind: "agent", name: "release-bot" });

    expect((await post(body)).status).toBe(200);

    // Off: no wake. On: one run with the request in its trigger.
    const off = (await (await post({ ...body, wake: true })).json()) as { woke: { skipped?: string } };
    expect(off.woke.skipped).toBe("The scout is off.");
    await scouts.updateScout(scoutId, { enabled: true });
    const on = (await (await post({ ...body, wake: true })).json()) as { woke: { runId: string } };
    expect(on.woke.runId).toMatch(/^run_/);
    await manager.idle();
    expect(calls[0]!.run.trigger.detail).toMatchObject({ by: "signal", requestedBy: "release-bot", watch: PR });

    const detail = (await (await app.fetch(new Request("http://x/api/scouts/release"))).json()) as { scout: { watches: { key: string }[] } };
    expect(detail.scout.watches.map((x) => x.key)).toEqual([PR]);
  });

  test("breachAfter needs that many breaches in a row; unknown results neither count nor break the run", async () => {
    const w = scouts.watches;
    const { signal } = await w.upsertSignal(scoutId, null, { name: "EU p99 latency", unit: "ms", limit: 100, breachAfter: 2 }, RUN);
    const check = async (status: "ok" | "breach" | "unknown") => (await w.recordChecks(scoutId, null, [{ signalId: signal.id, status, number: 1 }]))[0]!;
    expect(await check("breach")).toMatchObject({ status: "ok", lastNote: "Breach 1 of 2 in a row: not a breach yet." });
    expect((await check("unknown")).status).toBe("unknown");
    expect((await check("breach")).status).toBe("breach");
    expect((await check("ok")).status).toBe("ok");
    expect((await check("breach")).status).toBe("ok");
    // Observations keep the raw results for charts.
    expect((await w.observations(signal.id)).map((o) => o.status)).toEqual(["breach", "ok", "breach", "unknown", "breach"]);
  });

  test("a run starts with its open watches, standing signals and memories", async () => {
    const w = scouts.watches;
    await w.openWatch(scoutId, { key: PR, title: "#812 Retry checkout", start: true, signals: [{ name: "5xx", recipe: { kind: "mcp", calls: [{ tool: "mcp__datadog__query", args: { from: "{{now-1h}}" } }], read: "the 5xx share" }, expect: "< 0.5%" }] }, RUN);
    await w.openWatch(scoutId, { key: "pr:acme/shop#900" }, BOT);
    await w.openWatch(scoutId, { key: "pr:acme/shop#700", start: true }, RUN);
    await w.closeWatch(scoutId, { watch: "pr:acme/shop#700", verdict: "verified", summaryMd: "ok" });
    await w.upsertSignal(scoutId, null, { name: "Error budget" }, { kind: "setup" });
    await w.remember(scoutId, { key: "deploy-cursor", body: "deploy 41" }, RUN);

    await manager.dispatch(scoutId, { kind: "manual", detail: {} });
    await manager.idle();
    const memory = calls[0]!.memory;
    expect(memory.watches.map((x) => [x.key, x.status])).toEqual([
      [PR, "watching"],
      ["pr:acme/shop#900", "pending"],
    ]);
    expect(memory.standing.map((s) => s.name)).toEqual(["Error budget"]);

    const text = memoryPrompt(memory);
    expect(text).toContain("### #812 Retry checkout `pr:acme/shop#812`");
    expect(text).toContain("Recipe (mcp): mcp__datadog__query {\"from\":\"20");
    expect(text).toContain("Read: the 5xx share");
    expect(text).toContain("Pending since");
    expect(text).toContain("**deploy-cursor** (scout");
    expect(text).not.toContain("#700");
  });
});
