import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SetupTurnOutcome, SetupTurnParams } from "@vector/scouts";
import { RecordAlertInputSchema } from "@vector/shared";
import { createDatabase, type DbContext } from "../db/client.ts";
import { createVectorApp } from "../http.ts";
import { VectorStore } from "../store.ts";
import { ScoutManager } from "./manager.ts";
import { SetupManager } from "./setup.ts";
import { ScoutStore } from "./store.ts";
import { ScoutThreadStore } from "./threads.ts";

type Params = Omit<SetupTurnParams, "query">;
const OK: SetupTurnOutcome = { ok: true, costUsd: 0.02, error: null };

describe("setup threads", () => {
  let ctx: DbContext;
  let store: VectorStore;
  let scouts: ScoutStore;
  let threads: ScoutThreadStore;
  let manager: ScoutManager;
  let setup: SetupManager;
  let calls: Params[];
  let behavior: (p: Params) => Promise<SetupTurnOutcome>;
  let app: ReturnType<typeof createVectorApp>;

  beforeEach(async () => {
    ctx = await createDatabase(":memory:");
    store = new VectorStore(ctx.db);
    scouts = new ScoutStore(ctx.db);
    threads = new ScoutThreadStore(ctx.db);
    calls = [];
    behavior = async () => OK;
    const opts = {
      resolveClaude: () => "/usr/local/bin/claude",
      workDir: "/tmp/vector-setup-tests",
      gatherContext: async () => ({ tools: [{ name: "gh", detail: "signed in" }], mcpServers: [], sources: [] }),
    };
    manager = new ScoutManager(store, scouts, async () => ({ status: "succeeded", numTurns: 1, costUsd: 0, resultText: "ok", error: null }), {
      ...opts,
      tickMs: 60_000,
    });
    setup = new SetupManager(
      store,
      scouts,
      threads,
      manager,
      async (p) => {
        calls.push(p);
        return behavior(p);
      },
      opts,
    );
    await manager.start();
    await setup.start();
    app = createVectorApp({ store, scouts: { store: scouts, manager, threads, setup }, baseUrl: "http://x" });
  });

  afterEach(async () => {
    app.close();
    await setup.close();
    await manager.close();
    await ctx.close();
  });

  const post = (path: string, body: unknown = {}) =>
    app.fetch(new Request(`http://x${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

  test("the first turn starts a session and the next resumes it", async () => {
    const { thread } = (await (await post("/api/scout-threads")).json()) as { thread: { id: string } };
    expect((await post(`/api/scout-threads/${thread.id}/messages`, { message: "Watch my deploys" })).status).toBe(202);
    await setup.idle();
    await post(`/api/scout-threads/${thread.id}/messages`, { message: "Every hour" });
    await setup.idle();
    expect(calls.map((c) => c.resume)).toEqual([false, true]);
    expect(calls[0]!.context).toContain("gh (signed in)");
    expect(calls[1]!.context).toBeNull();
    expect(calls[0]!.threadId).toBe(thread.id);
    const saved = await threads.getThread(thread.id);
    expect(saved.status).toBe("idle");
    expect(saved.costUsd).toBeCloseTo(0.04);
    expect(saved.messages.map((m) => m.role)).toEqual(["person", "person"]);
  });

  test("a second message while the agent works gets 409", async () => {
    let finish!: () => void;
    behavior = () => new Promise((resolve) => (finish = () => resolve(OK)));
    const thread = await threads.createThread(null);
    await setup.send(thread.id, "one");
    while (!finish) await Bun.sleep(5);
    const res = await post(`/api/scout-threads/${thread.id}/messages`, { message: "two" });
    expect(res.status).toBe(409);
    finish();
    await setup.idle();
    expect(calls).toHaveLength(1);
  });

  test("save_scout creates the scout and links it; later saves patch it", async () => {
    behavior = async ({ host }) => {
      await host.message("agent", "Saving it.");
      await host.saveScout({ name: "deploys", title: "Deploys", instructions: "Watch deploys.", enabled: true });
      await host.saveScout({ triggers: [{ kind: "interval", everyMinutes: 30 }] });
      await host.writeNotebook("## Context\n\nProd is on fly.io.");
      await host.setState({ lastRelease: "v1.2.0" });
      return OK;
    };
    const thread = await threads.createThread(null);
    await setup.send(thread.id, "Watch my deploys");
    await setup.idle();
    const scout = await scouts.getScout("deploys");
    expect(scout.enabled).toBe(true);
    expect(scout.triggers).toEqual([{ kind: "interval", everyMinutes: 30 }]);
    expect(scout.notebookMd).toContain("fly.io");
    expect(scout.state).toEqual({ lastRelease: "v1.2.0" });
    const linked = await threads.getThread(thread.id);
    expect(linked.scoutName).toBe("deploys");
    expect((await threads.latestForScout(scout.id))?.id).toBe(thread.id);
    expect(linked.messages.map((m) => m.text)).toContain("Saving it.");
  });

  test("the name cannot change after the scout exists", async () => {
    let error = "";
    behavior = async ({ host }) => {
      await host.saveScout({ name: "deploys", title: "Deploys", instructions: "Watch." });
      await host.saveScout({ name: "other" }).catch((err: Error) => (error = err.message));
      return OK;
    };
    const thread = await threads.createThread(null);
    await setup.send(thread.id, "go");
    await setup.idle();
    expect(error).toContain("cannot change");
  });

  test("a failed turn leaves an error line and the thread idle", async () => {
    behavior = async () => ({ ok: false, costUsd: null, error: "budget exceeded" });
    const thread = await threads.createThread(null);
    await setup.send(thread.id, "go");
    await setup.idle();
    const after = await threads.getThread(thread.id);
    expect(after.status).toBe("idle");
    expect(after.messages.at(-1)).toMatchObject({ role: "error", text: "budget exceeded" });
  });

  test("a restart marks a running turn interrupted", async () => {
    const thread = await threads.createThread(null);
    await threads.setStatus(thread.id, "running");
    await new SetupManager(new VectorStore(ctx.db), scouts, threads, manager, async () => OK, {
      resolveClaude: () => null,
      workDir: "/tmp",
    }).start();
    const after = await threads.getThread(thread.id);
    expect(after.status).toBe("idle");
    expect(after.messages.at(-1)?.role).toBe("error");
  });

  test("questions and test runs become structured lines; stream events pass through", async () => {
    const streamed: unknown[] = [];
    setup.onChange((c) => {
      if (c.type === "thread.stream") streamed.push(c.event);
    });
    behavior = async ({ host }) => {
      host.stream({ kind: "text", text: "Look" });
      await host.saveScout({ name: "ci", title: "CI", instructions: "Watch CI." });
      await host.ask("Which branch?", [{ label: "main" }, { label: "release", description: "Release branches" }], false);
      await host.startRun();
      return OK;
    };
    const thread = await threads.createThread(null);
    await setup.send(thread.id, "Watch CI");
    await setup.idle();
    await manager.idle();
    const after = await threads.getThread(thread.id);
    const question = after.messages.find((m) => m.role === "question")!;
    expect(question.text).toBe("Which branch?");
    expect(question.data?.options?.map((o) => o.label)).toEqual(["main", "release"]);
    const run = after.messages.find((m) => m.role === "run")!;
    expect((await scouts.getRun(run.data!.runId!)).status).toBe("succeeded");
    expect(streamed).toEqual([{ kind: "text", text: "Look" }]);
  });

  test("get_timeline merges runs, notebook revisions and the scout's alerts, newest first", async () => {
    let timeline: unknown;
    behavior = async ({ host, resume }) => {
      if (!resume) {
        await host.saveScout({ name: "disk", title: "Disk", instructions: "Watch disk." });
        await host.writeNotebook("Normal is 80%.");
        await host.setState({ last: 82 });
        await host.startRun();
      } else {
        timeline = await host.timeline(10);
      }
      return OK;
    };
    const thread = await threads.createThread(null);
    await setup.send(thread.id, "Watch disk");
    await setup.idle();
    await manager.idle();
    await Bun.sleep(5); // Keep the alert's time after the run's.
    await store.recordAlert(RecordAlertInputSchema.parse({ title: "Disk 96% used", summary: "Free space is low.", severity: "P0", source: "scout:disk", dedupeKey: "scout:disk:disk" }));
    await Bun.sleep(5);
    await store.recordAlert(RecordAlertInputSchema.parse({ title: "Disk 70% used", summary: "Free space is back.", severity: "P0", state: "resolved", source: "scout:disk", dedupeKey: "scout:disk:disk" }));
    await store.recordAlert(RecordAlertInputSchema.parse({ title: "Other", summary: "Not this scout.", source: "elsewhere", dedupeKey: "other" }));
    await setup.send(thread.id, "Why did it alert?");
    await setup.idle();
    const t = timeline as { state: unknown; events: { type: string; at: string; state?: string | null }[] };
    expect(t.state).toEqual({ last: 82 });
    expect(t.events.map((e) => e.type).sort()).toEqual(["alert", "alert", "notebook", "run"]);
    // One event per alert timeline entry: the resolve, then the fire.
    expect(t.events.slice(0, 2).map((e) => [e.type, e.state])).toEqual([
      ["alert", "resolved"],
      ["alert", "firing"],
    ]);
    expect(t.events.map((e) => e.at)).toEqual([...t.events.map((e) => e.at)].sort().reverse());
  });
});
