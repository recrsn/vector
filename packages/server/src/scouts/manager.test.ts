import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ScoutInputSchema, type ScoutInput } from "@vector/shared";
import type { RunScoutParams, ScoutRunOutcome } from "@vector/scouts";
import { createDatabase, type DbContext } from "../db/client.ts";
import { createVectorApp } from "../http.ts";
import { VectorStore } from "../store.ts";
import { ScoutManager } from "./manager.ts";
import type { ScoutServices } from "./http.ts";
import { SetupManager } from "./setup.ts";
import { ScoutStore } from "./store.ts";
import { ScoutThreadStore } from "./threads.ts";

type Params = Omit<RunScoutParams, "query">;

const DONE: ScoutRunOutcome = { status: "succeeded", numTurns: 3, costUsd: 0.01, resultText: "All quiet.", error: null };

function input(over: Partial<ScoutInput> = {}): ScoutInput {
  return ScoutInputSchema.parse({ name: "watch", title: "Watch", instructions: "Watch things.", ...over });
}

describe("scouts", () => {
  let ctx: DbContext;
  let store: VectorStore;
  let scouts: ScoutStore;
  let manager: ScoutManager;
  let calls: Params[];
  let behavior: (p: Params) => Promise<ScoutRunOutcome>;
  let services: ScoutServices;

  beforeEach(async () => {
    ctx = await createDatabase(":memory:");
    store = new VectorStore(ctx.db);
    scouts = new ScoutStore(ctx.db);
    calls = [];
    behavior = async () => DONE;
    manager = new ScoutManager(
      store,
      scouts,
      async (p) => {
        calls.push(p);
        return behavior(p);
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
  });

  afterEach(async () => {
    await manager.close();
    await ctx.close();
  });

  test("a manual run records the outcome and the scout's writes", async () => {
    const scout = await scouts.createScout(input({ webhooks: [] }));
    behavior = async ({ host }) => {
      await host.writeNotebook("## Picture\n\nAll good.", "first look");
      await host.setState({ cursor: 42 });
      await host.recordAlert({ title: "Disk", summary: "Disk is full.", dedupeKey: "disk", severity: "P1" });
      await host.notify({ title: "Heads up", summary: "Look now." });
      host.log({ type: "text", text: "checked" });
      return DONE;
    };
    const { run } = await manager.dispatch(scout.id, { kind: "manual", detail: {} });
    await manager.idle();

    const detail = await scouts.getRunDetail(run!.id);
    expect(detail.status).toBe("succeeded");
    expect(detail.resultText).toBe("All quiet.");
    expect(detail.outputs.itemIds).toHaveLength(2);
    expect(detail.outputs.notebookRevisions).toEqual([1]);
    expect(detail.log.map((l) => l.text)).toContain("checked");

    const after = await scouts.getScout(scout.id);
    expect(after.notebookMd).toContain("All good.");
    expect(after.state).toEqual({ cursor: 42 });
    expect(after.lastRunStatus).toBe("succeeded");

    const alert = await store.getItem({ dedupeKey: "scout:watch:disk" });
    expect(alert?.source).toBe("scout:watch");
    expect(alert?.metadata.scoutRunId).toBe(run!.id);
    const notes = await store.listItems({ category: "notification" });
    expect(notes[0]?.metadata.notify).toBe(true);
  });

  test("only manual runs start a scout that is off", async () => {
    const scout = await scouts.createScout(input());
    const skipped = await manager.dispatch(scout.id, { kind: "interval", detail: {} });
    expect(skipped.skipped).toBe("The scout is off.");
    expect(calls).toHaveLength(0);
  });

  test("triggers that fire while a scout runs fold into one follow-up", async () => {
    const scout = await scouts.createScout(input({ enabled: true }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    behavior = async () => {
      if (calls.length === 1) await gate;
      return DONE;
    };
    await manager.dispatch(scout.id, { kind: "manual", detail: { n: 1 } });
    expect((await manager.dispatch(scout.id, { kind: "manual", detail: { n: 2 } })).coalesced).toBe(true);
    expect((await manager.dispatch(scout.id, { kind: "manual", detail: { n: 3 } })).coalesced).toBe(true);
    release();
    await manager.idle();
    expect(calls.map((c) => c.run.trigger.detail.n)).toEqual([1, 3]);
  });

  test("event triggers match filters and ignore the scout's own items", async () => {
    await scouts.createScout(
      input({ enabled: true, triggers: [{ kind: "event", changes: ["created"], itemKinds: ["alert"], cooldownSeconds: 0 }] }),
    );
    await store.recordUpdate({ title: "FYI", summary: "Nothing.", category: "update", severity: "info" });
    await store.recordAlert({
      title: "Own",
      summary: "Mine.",
      dedupeKey: "own",
      source: "scout:watch",
      category: "alert",
      severity: "P1",
      state: "firing",
    });
    await store.recordAlert({ title: "API down", summary: "5xx.", dedupeKey: "api", category: "alert", severity: "P0", state: "firing" });
    await new Promise((r) => setTimeout(r, 20));
    await manager.idle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.run.trigger).toMatchObject({ kind: "event", detail: { change: "created", title: "API down" } });
  });

  test("interval triggers run when due and schedule the next run", async () => {
    const scout = await scouts.createScout(input({ enabled: true, triggers: [{ kind: "interval", everyMinutes: 5 }] }));
    await manager.afterConfigChange(scout.id);
    const due = (await scouts.getScout(scout.id)).nextRunAt!;
    await manager.tick(new Date(Date.parse(due) - 1000));
    expect(calls).toHaveLength(0);
    await manager.tick(new Date(Date.parse(due) + 1000));
    await manager.idle();
    expect(calls).toHaveLength(1);
    expect(Date.parse((await scouts.getScout(scout.id)).nextRunAt!)).toBeGreaterThan(Date.parse(due));
  });

  test("a missing claude fails the run with a clear error", async () => {
    const lonely = new ScoutManager(store, scouts, async () => DONE, { resolveClaude: () => null, workDir: "/tmp" });
    const scout = await scouts.createScout(input());
    const { run } = await lonely.dispatch(scout.id, { kind: "manual", detail: {} });
    await lonely.idle();
    const detail = await scouts.getRun(run!.id);
    expect(detail.status).toBe("failed");
    expect(detail.error).toContain("not on PATH");
  });

  test("runs left over from a crash become interrupted at start", async () => {
    const scout = await scouts.createScout(input());
    const run = await scouts.createRun(scout.id, { kind: "manual", detail: {} });
    await scouts.updateRun(run.id, { status: "running" });
    await new ScoutManager(store, scouts, async () => DONE, { resolveClaude: () => null, workDir: "/tmp" }).start();
    expect((await scouts.getRun(run.id)).status).toBe("interrupted");
  });

  test("the webhook trigger needs the token and a webhook trigger", async () => {
    const app = createVectorApp({ store, scouts: services, baseUrl: "http://x" });
    const scout = await scouts.createScout(input({ enabled: true, triggers: [{ kind: "webhook" }] }));
    const post = (token: string) =>
      app.fetch(
        new Request(`http://x/api/scouts/watch/trigger`, {
          method: "POST",
          headers: { "x-vector-scout-token": token, "content-type": "application/json" },
          body: JSON.stringify({ deploy: "v2" }),
        }),
      );
    expect((await post("wrong")).status).toBe(403);
    expect((await post(scout.webhookToken)).status).toBe(202);
    await manager.idle();
    expect(calls[0]!.run.trigger).toEqual({ kind: "webhook", detail: { body: { deploy: "v2" } } });
    app.close();
  });

  test("notebook writes keep revisions and skip unchanged text", async () => {
    const scout = await scouts.createScout(input());
    expect(await scouts.writeNotebook(scout.id, "one")).toBe(1);
    expect(await scouts.writeNotebook(scout.id, "one")).toBe(1);
    expect(await scouts.writeNotebook(scout.id, "two", { note: "edit" })).toBe(2);
    expect((await scouts.getRevision(scout.id, 1))?.bodyMd).toBe("one");
    expect((await scouts.listRevisions(scout.id)).map((r) => r.revision)).toEqual([2, 1]);
  });

  test("two dispatches at once start one run and one follow-up", async () => {
    const scout = await scouts.createScout(input({ enabled: true }));
    const results = await Promise.all([
      manager.dispatch(scout.id, { kind: "webhook", detail: { n: 1 } }),
      manager.dispatch(scout.id, { kind: "webhook", detail: { n: 2 } }),
    ]);
    expect(results.filter((r) => r.run).length).toBe(1);
    expect(results.filter((r) => r.coalesced).length).toBe(1);
    await manager.idle();
    expect(calls).toHaveLength(2);
  });

  test("a run whose setup throws ends as failed", async () => {
    const scout = await scouts.createScout(input({ cwd: "/dev/null/nope" }));
    const { run } = await manager.dispatch(scout.id, { kind: "manual", detail: {} });
    await manager.idle();
    const after = await scouts.getRun(run!.id);
    expect(after.status).toBe("failed");
    expect(after.error).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  test("PATCH changes only the fields it sends, and null clears optional ones", async () => {
    const app = createVectorApp({ store, scouts: services, baseUrl: "http://x" });
    await scouts.createScout(
      input({ triggers: [{ kind: "interval", everyMinutes: 15 }], model: "claude-sonnet-5-5", maxTurns: 7, effort: "high", maxBudgetUsd: 2, cwd: "/tmp/w" }),
    );
    const patch = (body: unknown) =>
      app.fetch(new Request("http://x/api/scouts/watch", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect((await patch({ enabled: true })).status).toBe(200);
    let after = await scouts.getScout("watch");
    expect(after).toMatchObject({ enabled: true, model: "claude-sonnet-5-5", maxTurns: 7, effort: "high", maxBudgetUsd: 2, cwd: "/tmp/w" });
    expect(after.triggers).toEqual([{ kind: "interval", everyMinutes: 15 }]);
    expect(after.nextRunAt).not.toBeNull();
    expect((await patch({ effort: null, maxTurns: null, maxBudgetUsd: null, timeoutMinutes: null, cwd: null })).status).toBe(200);
    after = await scouts.getScout("watch");
    expect(after).toMatchObject({ effort: null, maxTurns: null, maxBudgetUsd: null, timeoutMinutes: null, cwd: null });
    app.close();
  });

  describe("tiers", () => {
    /** A scout with a checker model and one standing signal that last read ok. */
    async function tiered(checkerModel: string | null = "claude-haiku-5-5") {
      const scout = await scouts.createScout(input({ checkerModel: checkerModel ?? undefined, enabled: true, triggers: [{ kind: "interval", everyMinutes: 30 }] }));
      const { signal } = await scouts.watches.upsertSignal(
        scout.id,
        null,
        { name: "API health", how: "curl -s localhost/health", expect: "ok" },
        { kind: "setup" },
      );
      await scouts.watches.recordChecks(scout.id, null, [{ signalId: signal.id, status: "ok", value: "200" }]);
      return { scout, signal };
    }
    const interval = { kind: "interval" as const, detail: {} };

    test("a routine interval wake runs the checker; other wakes run the analyst", async () => {
      const { scout } = await tiered();
      const { run } = await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["checker"]);
      expect(await scouts.getRun(run!.id)).toMatchObject({ tier: "checker", model: "claude-haiku-5-5" });

      await manager.dispatch(scout.id, { kind: "manual", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["checker", "analyst"]);
      expect((await scouts.listRuns(scout.id, 1))[0]).toMatchObject({ tier: "analyst", model: "claude-opus-5-5" });
    });

    test("without a checker model, or with a signal that has no recipe, an interval wake runs the analyst", async () => {
      const { scout } = await tiered(null);
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      await scouts.updateScout(scout.id, { checkerModel: "claude-haiku-5-5" });
      await scouts.watches.upsertSignal(scout.id, null, { name: "Queue depth" }, { kind: "setup" });
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["analyst", "analyst"]);
    });

    test("a breach the checker saves starts one analyst run with the reason", async () => {
      const { scout, signal } = await tiered();
      behavior = async ({ host, tier }) => {
        if (tier === "checker") await host.recordChecks({ checks: [{ signalId: signal.id, status: "breach", value: "500" }] });
        return DONE;
      };
      const { run } = await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["checker", "analyst"]);
      expect(calls[1]!.run.trigger).toEqual({
        kind: "escalation",
        detail: { escalatedFrom: run!.id, reasons: ["API health went from ok to breach (500)."] },
      });
    });

    test("a checker that asks escalates; a quiet or cancelled checker does not", async () => {
      const { scout, signal } = await tiered();
      behavior = async ({ host, tier }) => {
        await host.recordChecks({ checks: [{ signalId: signal.id, status: "ok", value: "200" }] });
        if (tier === "checker") await host.escalate(["Deploy 41 is new."]);
        return DONE;
      };
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["checker", "analyst"]);
      expect(calls[1]!.run.trigger.detail.reasons).toEqual(["Deploy 41 is new."]);

      behavior = async ({ host }) => {
        await host.recordChecks({ checks: [{ signalId: signal.id, status: "ok", value: "200" }] });
        return DONE;
      };
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls).toHaveLength(3);
    });

    test("a failed checker escalates", async () => {
      const { scout } = await tiered();
      behavior = async ({ tier }) => (tier === "checker" ? { ...DONE, status: "failed", error: "recipe broke" } : DONE);
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["checker", "analyst"]);
      expect(calls[1]!.run.trigger.detail.reasons).toEqual(["The checker run failed: recipe broke"]);
    });

    test("after an escalated analyst run fails, the next interval wake runs the analyst", async () => {
      const { scout, signal } = await tiered();
      behavior = async ({ host, tier }) => {
        if (tier === "checker") {
          await host.recordChecks({ checks: [{ signalId: signal.id, status: "breach", value: "500" }] });
          return DONE;
        }
        return { ...DONE, status: "failed", error: "analyst crashed" };
      };
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["checker", "analyst"]);
      // The breach lasts, so a checker would see no change and stay silent.
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["checker", "analyst", "analyst"]);
    });

    test("an interval that arrives during a run does not replace a waiting escalation", async () => {
      const { scout } = await tiered();
      let first = true;
      behavior = async () => {
        if (first) {
          first = false;
          await manager.dispatch(scout.id, { kind: "escalation", detail: { reasons: ["x"] } });
          await manager.dispatch(scout.id, interval);
        }
        return DONE;
      };
      await manager.dispatch(scout.id, { kind: "manual", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.run.trigger.kind)).toEqual(["manual", "escalation"]);
    });
  });
});
