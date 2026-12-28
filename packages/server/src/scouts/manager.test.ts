import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTEBOOK_MAX_CHARS, ScoutInputSchema, triggerAsks, type ScoutInput } from "@vector/shared";
import type { RunScoutParams, ScoutRunOutcome } from "@vector/scouts";
import { createDatabase, type DbContext } from "../db/client.ts";
import { createVectorApp } from "../http.ts";
import { VectorStore } from "../store.ts";
import { TaskStore } from "../tasks/store.ts";
import { ScoutManager } from "./manager.ts";
import type { ScoutServices } from "./http.ts";
import { SetupManager } from "./setup.ts";
import { ScoutStore } from "./store.ts";
import { ScoutThreadStore } from "./threads.ts";
import { holdTrigger } from "./tiers.ts";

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

  test("a run revises its own instructions and logs it; a notebook over the limit is refused", async () => {
    const scout = await scouts.createScout(input({ instructions: "Run `gh run list --workflow old.yaml`." }));
    const results: unknown[] = [];
    behavior = async ({ host }) => {
      results.push(await host.reviseInstructions({ oldText: "old.yaml", newText: "deploy-prod.yaml", reason: "The workflow was renamed." }));
      await host.reviseInstructions({ oldText: "missing", newText: "x", reason: "r" }).catch((e: Error) => results.push(e.message));
      await host.writeNotebook("x".repeat(NOTEBOOK_MAX_CHARS + 1)).catch((e: Error) => results.push(e.message));
      await host.logEvent({ title: "EU deploy recovered", bodyMd: "Run 42 succeeded." });
      return DONE;
    };
    const { run } = await manager.dispatch(scout.id, { kind: "manual", detail: {} });
    await manager.idle();

    expect((await scouts.getScout(scout.id)).instructions).toBe("Run `gh run list --workflow deploy-prod.yaml`.");
    expect(results[0]).toMatchObject({ revised: true });
    expect(results[1]).toContain("does not occur in your instructions");
    expect(results[2]).toContain(`the limit is ${NOTEBOOK_MAX_CHARS}`);
    const events = await scouts.watches.listEvents(scout.id);
    expect(events.map((e) => [e.kind, e.runId])).toEqual([
      ["note", run!.id],
      ["change", run!.id],
    ]);
    expect(events[1]!.title).toBe("Revised its instructions: The workflow was renamed.");
    expect(events[1]!.bodyMd).toContain("> old.yaml");
    expect(events[1]!.bodyMd).toContain("> deploy-prod.yaml");

    const res = await createVectorApp({ store, tasks: new TaskStore(ctx.db), scouts: services, baseUrl: "http://x" }).fetch(new Request(`http://x/api/scouts/${scout.id}`));
    const { scout: detail } = (await res.json()) as { scout: { timeline: { type: string }[] } };
    expect(detail.timeline.filter((e) => e.type === "event")).toHaveLength(2);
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

  test("a false-alarm close starts a feedback run for the scout that raised it, and the run sees the closure", async () => {
    const scout = await scouts.createScout(input({ enabled: true }));
    const off = await scouts.createScout(input({ name: "quiet", title: "Quiet" }));
    behavior = async ({ host, run }) => {
      if (run.trigger.kind === "manual") {
        await host.recordAlert({ title: "Worker errors high", summary: "s", dedupeKey: "worker-errors", severity: "P2" });
      }
      return DONE;
    };
    await manager.dispatch(scout.id, { kind: "manual", detail: {} });
    await manager.dispatch(off.id, { kind: "manual", detail: {} });
    await manager.idle();
    const mine = (await store.getItem({ dedupeKey: "scout:watch:worker-errors" }))!;
    const theirs = (await store.getItem({ dedupeKey: "scout:quiet:worker-errors" }))!;

    // A plain resolve teaches nothing at once; a false alarm wakes the scout, unless it is off.
    await store.updateItem({ itemId: mine.id, status: "acknowledged" }, "ui");
    await store.updateItem({ itemId: mine.id, status: "resolved", reason: "false_alarm", note: "Deploy retries." }, "ui");
    await store.updateItem({ itemId: theirs.id, status: "resolved", reason: "false_alarm" }, "mcp");
    await new Promise((r) => setTimeout(r, 20));
    await manager.idle();

    expect(calls).toHaveLength(3);
    const feedback = calls[2]!;
    expect(feedback.scout.id).toBe(scout.id);
    expect(feedback.tier).toBe("analyst");
    expect(feedback.run.trigger).toEqual({
      kind: "feedback",
      detail: { itemId: mine.id, dedupeKey: "worker-errors", title: "Worker errors high", reason: "false_alarm", closedBy: "person", note: "Deploy retries." },
    });
    expect(feedback.memory.alerts).toHaveLength(0);
    expect(feedback.memory.closedAlerts).toEqual([
      expect.objectContaining({ dedupeKey: "worker-errors", status: "resolved", closedAs: "resolved", closedBy: "ui", reason: "false_alarm", note: "Deploy retries." }),
    ]);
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
    const app = createVectorApp({ store, tasks: new TaskStore(ctx.db), scouts: services, baseUrl: "http://x" });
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
    const app = createVectorApp({ store, tasks: new TaskStore(ctx.db), scouts: services, baseUrl: "http://x" });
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

  describe("script recipes", () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "vector-recipes-"));
      mkdirSync(join(dir, "recipes"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const script = (name: string, body: string) => writeFileSync(join(dir, "recipes", name), body);
    const recipe = (name: string, ...args: string[]) => ({ kind: "script" as const, script: `recipes/${name}`, args });

    test("Vector runs scripts itself: a checker run with only scripts needs no model, and a breach escalates", async () => {
      script("api.sh", `echo run >> calls\necho '{"key":"latency","value":"120 ms","number":120}'\necho '{"key":"errors","status":"ok","value":"0%"}'\n`);
      const scout = await scouts.createScout(input({ cwd: dir, checkerModel: "claude-haiku-5-5", enabled: true, triggers: [{ kind: "interval", everyMinutes: 15 }] }));
      const by = { kind: "setup" } as const;
      const { signal: latency } = await scouts.watches.upsertSignal(scout.id, null, { key: "latency", name: "API p99 latency", recipe: recipe("api.sh"), unit: "ms", limit: 100 }, by);
      const { signal: errors } = await scouts.watches.upsertSignal(scout.id, null, { key: "errors", name: "API error share", recipe: recipe("api.sh") }, by);
      await scouts.watches.recordChecks(scout.id, null, [
        { signalId: latency.id, status: "ok", number: 80 },
        { signalId: errors.id, status: "ok" },
      ]);

      const { run } = await manager.dispatch(scout.id, { kind: "interval", detail: {} });
      await manager.idle();
      // No checker model ran; the breach started an analyst run, which saw the script results.
      expect(calls.map((c) => c.tier)).toEqual(["analyst"]);
      const checker = await scouts.getRunDetail(run!.id);
      expect(checker).toMatchObject({ status: "succeeded", tier: "checker", model: null });
      expect(checker.resultText).toContain("API p99 latency: breach (120 ms)");
      expect(calls[0]!.run.trigger.detail.reasons).toEqual(["API p99 latency went from ok to breach (120 ms)."]);
      expect(calls[0]!.memory.standing.find((x) => x.id === latency.id)).toMatchObject({ status: "breach", lastNum: 120 });
      // One command serves both signals: it ran once per run.
      expect(readFileSync(join(dir, "calls"), "utf8").trim().split("\n")).toHaveLength(2);
    });

    test("a script can ask for the analyst, and a broken script reads unknown with the error", async () => {
      script("deploys.sh", `echo '{"status":"ok","value":"run 42","escalate":"Deploy 42 is new."}'\n`);
      script("broken.sh", `echo "not json"; echo boom >&2; exit 3\n`);
      const scout = await scouts.createScout(input({ cwd: dir, checkerModel: "claude-haiku-5-5", enabled: true, triggers: [{ kind: "interval", everyMinutes: 15 }] }));
      const by = { kind: "setup" } as const;
      const { signal: deploys } = await scouts.watches.upsertSignal(scout.id, null, { name: "New deploys", recipe: recipe("deploys.sh") }, by);
      const { signal: broken } = await scouts.watches.upsertSignal(scout.id, null, { name: "Broken", recipe: recipe("broken.sh") }, by);
      await scouts.watches.recordChecks(scout.id, null, [
        { signalId: deploys.id, status: "ok" },
        { signalId: broken.id, status: "unknown" },
      ]);
      await manager.dispatch(scout.id, { kind: "interval", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["analyst"]);
      expect(calls[0]!.run.trigger.detail.reasons).toEqual(["New deploys: Deploy 42 is new."]);
      const after = await scouts.watches.getSignal(scout.id, broken.id);
      expect(after.status).toBe("unknown");
      expect(after.lastNote).toContain("The recipe failed: Exit 3.");
      expect(after.lastNote).toContain("boom");
    });

    test("add_signal runs a script once and saves nothing when it prints no result; names are plain words", async () => {
      script("good.sh", `echo '{"value":"3","number":3}'\n`);
      script("silent.sh", `true\n`);
      const scout = await scouts.createScout(input({ cwd: dir }));
      const results: unknown[] = [];
      behavior = async ({ host }) => {
        results.push(await host.addSignal({ name: "Queue depth", recipe: recipe("good.sh"), unit: "jobs", limit: 10 }));
        results.push(await host.addSignal({ name: "Silent", recipe: recipe("silent.sh") }).catch((e: Error) => e.message));
        results.push(await host.addSignal({ name: "RED duration: x", request: "p99" }).catch((e: Error) => e.message));
        return DONE;
      };
      await manager.dispatch(scout.id, { kind: "manual", detail: {} });
      await manager.idle();
      expect(results[0]).toMatchObject({ created: true, scriptResult: { value: "3", number: 3 } });
      expect(results[1]).toContain("Nothing was saved. Vector ran bash recipes/silent.sh for silent and got no result: Exit 0. It printed no JSON line.");
      expect(String(results[2])).toContain("no colon");
      expect((await scouts.watches.standingSignals(scout.id)).map((x) => x.name)).toEqual(["Queue depth"]);
    });
  });

  describe("tiers", () => {
    /** A scout with a checker model and one standing signal that last read ok. */
    async function tiered(checkerModel: string | null = "claude-haiku-5-5") {
      const scout = await scouts.createScout(input({ checkerModel: checkerModel ?? undefined, enabled: true, triggers: [{ kind: "interval", everyMinutes: 30 }] }));
      const { signal } = await scouts.watches.upsertSignal(
        scout.id,
        null,
        { name: "API health", recipe: { kind: "mcp", calls: [{ tool: "mcp__api__health", args: {} }], read: "the status" }, expect: "ok" },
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

    test("an analyst run carries on from the last analyst run, with the scout's open alerts and events", async () => {
      const { scout } = await tiered();
      behavior = async ({ host, tier }) => {
        if (tier === "analyst") {
          await host.recordAlert({ title: "EU p95 high", summary: "EU p95 is high.", dedupeKey: "red-eu", severity: "P2" });
          await host.logEvent({ kind: "fix", title: "Fixed eu-red.sh window" });
          return { ...DONE, resultText: "Analyst one." };
        }
        return { ...DONE, resultText: "Checker one." };
      };
      await manager.dispatch(scout.id, { kind: "manual", detail: {} });
      await manager.idle();
      await manager.dispatch(scout.id, interval);
      await manager.idle();
      await manager.dispatch(scout.id, { kind: "manual", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["analyst", "checker", "analyst"]);
      const last = calls[2]!;
      expect(last.previousRun?.resultText).toBe("Analyst one.");
      expect(last.memory.alerts).toEqual([expect.objectContaining({ dedupeKey: "red-eu", status: "firing", severity: "P2" })]);
      expect(last.memory.events).toEqual([expect.objectContaining({ kind: "fix", title: "Fixed eu-red.sh window" })]);
      // The checker sees the open alerts too, so it does not escalate to ask.
      expect(calls[1]!.memory.alerts).toHaveLength(1);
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

  describe("wakes", () => {
    const past = () => new Date(Date.now() - 60_000).toISOString();
    /** Move a watch's checkAt into the past, as if its time had come. */
    async function overdue(watchId: string) {
      await ctx.db.updateTable("scout_watches").set({ check_at: past() }).where("id", "=", watchId).execute();
    }
    async function wakeable() {
      const scout = await scouts.createScout(input({ enabled: true, triggers: [] }));
      const { watch } = await scouts.watches.openWatch(
        scout.id,
        { key: "pr:o/r#1", checkInMinutes: 60, checkReason: "Clear the flag after the soak." },
        { kind: "agent", name: "release-bot" },
      );
      return { scout, watch };
    }

    test("a scout with no interval trigger wakes once when a watch's checkAt comes", async () => {
      const { scout, watch } = await wakeable();
      expect(watch.checkReason).toBe("Clear the flag after the soak.");
      expect((await scouts.getScout(scout.id)).nextWakeAt).toBe(watch.checkAt);
      await manager.tick();
      await manager.idle();
      expect(calls).toHaveLength(0);

      await overdue(watch.id);
      await manager.tick();
      await manager.idle();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.tier).toBe("analyst");
      expect(calls[0]!.run.trigger).toMatchObject({
        kind: "scheduled",
        detail: { watches: [{ key: "pr:o/r#1", reason: "Clear the flag after the soak." }] },
      });

      await manager.tick();
      await manager.idle();
      expect(calls).toHaveLength(1);
      const after = await scouts.watches.getWatch(scout.id, watch.id);
      expect(after.wakeHandledAt).toBe(calls[0]!.run.startedAt ?? (await scouts.getRun(calls[0]!.run.id)).startedAt);
      expect((await scouts.getScout(scout.id)).nextWakeAt).toBeNull();
    });

    test("a run woken for a watch that fails retries in 15 minutes, not on every tick", async () => {
      const { scout, watch } = await wakeable();
      behavior = async () => ({ ...DONE, status: "failed", error: "boom" });
      await overdue(watch.id);
      await manager.tick();
      await manager.idle();
      await manager.tick();
      await manager.idle();
      expect(calls).toHaveLength(1);
      const after = await scouts.watches.getWatch(scout.id, watch.id);
      const minutes = (Date.parse(after.checkAt!) - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(14);
      expect(minutes).toBeLessThanOrEqual(15);
      expect(after.checkReason).toBe("Clear the flag after the soak.");
    });

    test("a run that throws before it starts does not restart on every tick", async () => {
      const { scout, watch } = await wakeable();
      await scouts.updateScout(scout.id, { cwd: "/dev/null/nope" });
      await overdue(watch.id);
      await manager.tick();
      await manager.idle();
      await manager.tick();
      await manager.idle();
      const runs = await scouts.listRuns(scout.id, 5);
      expect(runs.map((r) => r.status)).toEqual(["failed"]);
      expect(Date.parse((await scouts.watches.getWatch(scout.id, watch.id)).checkAt!)).toBeGreaterThan(Date.now() + 14 * 60_000);
    });

    test("a wake that comes due during a run starts one run after it", async () => {
      const { scout, watch } = await wakeable();
      let first = true;
      behavior = async () => {
        if (first) {
          first = false;
          await overdue(watch.id);
          await manager.tick();
          await manager.tick();
        }
        return DONE;
      };
      await manager.dispatch(scout.id, { kind: "manual", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.run.trigger.kind)).toEqual(["manual", "scheduled"]);
      await manager.tick();
      await manager.idle();
      expect(calls).toHaveLength(2);
    });

    test("a wake an earlier analyst run handled does not start its held follow-up", async () => {
      const { scout, watch } = await wakeable();
      await overdue(watch.id);
      let first = true;
      behavior = async () => {
        if (first) {
          first = false;
          // Held while busy; the running analyst saw the wake, so it is handled by the time this would run.
          await manager.tick();
        }
        return DONE;
      };
      await manager.dispatch(scout.id, { kind: "manual", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.run.trigger.kind)).toEqual(["manual"]);
    });

    test("the end of a window wakes the scout, and a due wake turns an interval wake into an analyst run", async () => {
      const scout = await scouts.createScout(input({ checkerModel: "claude-haiku-5-5", enabled: true, triggers: [{ kind: "interval", everyMinutes: 30 }] }));
      const { watch } = await scouts.watches.openWatch(
        scout.id,
        { key: "pr:o/r#2", start: true, windowMinutes: 60, signals: [{ name: "5xx", recipe: { kind: "mcp", calls: [{ tool: "mcp__api__errors", args: {} }], read: "the 5xx count" }, expect: "low" }] },
        { kind: "run" },
      );
      await scouts.watches.recordChecks(scout.id, null, [{ signalId: watch.signals[0]!.id, status: "ok" }]);
      await ctx.db.updateTable("scout_watches").set({ closes_at: past() }).where("id", "=", watch.id).execute();
      await manager.dispatch(scout.id, { kind: "interval", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["analyst"]);
      // Handled: the next interval wake is a routine check again.
      await manager.dispatch(scout.id, { kind: "interval", detail: {} });
      await manager.idle();
      expect(calls.map((c) => c.tier)).toEqual(["analyst", "checker"]);
    });

    test("an overdue wake fires once after a restart", async () => {
      const { watch } = await wakeable();
      await overdue(watch.id);
      await manager.close();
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
      await manager.tick();
      await manager.idle();
      await manager.tick();
      await manager.idle();
      expect(calls.map((c) => c.run.trigger.kind)).toEqual(["scheduled"]);
    });

    test("checkAt null clears a wake, and closing a watch clears it too", async () => {
      const { scout, watch } = await wakeable();
      const cleared = await scouts.watches.openWatch(scout.id, { key: watch.key, checkAt: null }, { kind: "run" });
      expect(cleared.watch).toMatchObject({ checkAt: null, checkReason: null });
      await scouts.watches.openWatch(scout.id, { key: watch.key, checkInMinutes: 5 }, { kind: "run" });
      const closed = await scouts.watches.closeWatch(scout.id, { watch: watch.key, verdict: "verified", summaryMd: "Clean." });
      expect(closed.checkAt).toBeNull();
      expect(await scouts.getScout(scout.id)).toMatchObject({ openWatches: 0, nextWakeAt: null });
    });
  });

  describe("requests", () => {
    /** A run that holds until released, so other triggers arrive while it works. */
    function blockRuns() {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      behavior = async () => {
        await gate;
        return DONE;
      };
      return () => {
        behavior = async () => DONE;
        release();
      };
    }

    test("a request made while the scout is busy rides on the next run, whatever else arrives", async () => {
      const scout = await scouts.createScout(input({ enabled: true, triggers: [] }));
      const release = blockRuns();
      const { run: live } = await manager.dispatch(scout.id, { kind: "interval", detail: {} });
      const asked = await manager.dispatch(scout.id, { kind: "manual", detail: { reason: "re-check pr:o/r#812 now" } });
      expect(asked).toMatchObject({ run: null, coalesced: true, liveRunId: live!.id });
      // A scheduled trigger does not replace a held request.
      await manager.dispatch(scout.id, { kind: "scheduled", detail: { watches: [] } });
      await manager.dispatch(scout.id, { kind: "manual", detail: { reason: "is the EU deploy done?" } });
      await manager.dispatch(scout.id, { kind: "webhook", detail: { reason: "a webhook field, not a request" } });
      release();
      await manager.idle();
      expect(calls).toHaveLength(2);
      const follow = calls[1]!.run.trigger;
      expect(follow.kind).toBe("webhook");
      expect(triggerAsks(follow).sort()).toEqual(["is the EU deploy done?", "re-check pr:o/r#812 now"]);
    });

    test("an escalation keeps the held request", () => {
      const held = { kind: "manual" as const, detail: { reason: "look at checkout" } };
      const next = holdTrigger({ kind: "escalation", detail: { reasons: ["breach"] } }, held);
      expect(next.kind).toBe("escalation");
      expect(triggerAsks(next)).toEqual(["look at checkout"]);
      expect(holdTrigger({ kind: "interval", detail: {} }, held)).toBe(held);
    });

    test("a run started for a request still handles a due wake", async () => {
      const scout = await scouts.createScout(input({ enabled: true, triggers: [] }));
      const { watch } = await scouts.watches.openWatch(scout.id, { key: "pr:o/r#2", checkInMinutes: 60, checkReason: "Soak done." }, { kind: "agent", name: "bot" });
      await ctx.db.updateTable("scout_watches").set({ check_at: new Date(Date.now() - 60_000).toISOString() }).where("id", "=", watch.id).execute();
      await manager.dispatch(scout.id, { kind: "manual", detail: { reason: "re-check pr:o/r#9 now" } });
      await manager.idle();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.tier).toBe("analyst");
      expect((await scouts.watches.getWatch(scout.id, watch.id)).wakeHandledAt).not.toBeNull();
      expect((await scouts.getScout(scout.id)).nextWakeAt).toBeNull();
    });
  });
});
