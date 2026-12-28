import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MCP_UI_MIME_TYPE, MCP_UI_RESOURCES } from "@vector/shared";
import { createDatabase, type DbContext } from "../db/client.ts";
import { createVectorApp } from "../http.ts";
import { ScoutManager } from "../scouts/manager.ts";
import { SetupManager } from "../scouts/setup.ts";
import { ScoutThreadStore } from "../scouts/threads.ts";
import { ScoutStore } from "../scouts/store.ts";
import { VectorStore } from "../store.ts";
import { TaskStore } from "../tasks/store.ts";
import { signWebhookPayload } from "../webhook.ts";

describe("Vector Streamable HTTP MCP + Events + UI integration", () => {
  let ctx: DbContext;
  let server: ReturnType<typeof Bun.serve>;
  let app: ReturnType<typeof createVectorApp>;
  let baseUrl: string;
  let store: VectorStore;

  beforeEach(async () => {
    ctx = await createDatabase(":memory:");
    store = new VectorStore(ctx.db);
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        return app.fetch(req);
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
    const scoutStore = new ScoutStore(ctx.db);
    const manager = new ScoutManager(store, scoutStore, async () => ({ status: "succeeded", numTurns: 0, costUsd: 0, resultText: null, error: null }), { resolveClaude: () => null, workDir: "/tmp" });
    const threads = new ScoutThreadStore(ctx.db);
    const setup = new SetupManager(store, scoutStore, threads, manager, async () => ({ ok: true, costUsd: 0, error: null }), {
      resolveClaude: () => null,
      workDir: "/tmp",
    });
    app = createVectorApp({ store, tasks: new TaskStore(ctx.db), scouts: { store: scoutStore, manager, threads, setup }, baseUrl });
  });

  afterEach(async () => {
    app.close();
    server.stop(true);
    await ctx.close();
  });

  async function mcpCall(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
    });
    const json = (await res.json()) as {
      result?: Record<string, unknown>;
      error?: { code: number; message: string };
    };
    return {
      sessionId: res.headers.get("mcp-session-id")!,
      json,
    };
  }

  it("advertises MCP Events and MCP UI capabilities and serves ui:// resources", async () => {
    const { sessionId, json } = await mcpCall("initialize", {
      protocolVersion: "2026-07-28",
    });
    expect(sessionId).toBeTruthy();

    const caps = (json.result?.capabilities ?? {}) as Record<string, unknown>;
    const extensions = (caps.extensions ?? {}) as Record<string, unknown>;
    expect(extensions["io.modelcontextprotocol/events"]).toBeTruthy();
    expect(extensions["io.modelcontextprotocol/ui"]).toBeTruthy();

    const toolsRes = await mcpCall("tools/list", {}, sessionId);
    const tools = (toolsRes.json.result?.tools ?? []) as Array<{
      name: string;
      _meta?: { ui?: { resourceUri?: string } };
    }>;
    const viewOf = (name: string) => tools.find((t) => t.name === name)?._meta?.ui?.resourceUri;
    for (const name of [
      "record_decision",
      "record_alert",
      "record_update",
      "get_item",
      "update_item",
      "wait_for_decision",
      "resolve_decision",
    ]) {
      expect(viewOf(name)).toBe(MCP_UI_RESOURCES.item);
    }
    expect(viewOf("list_items")).toBe(MCP_UI_RESOURCES.list);
    expect(viewOf("open_inbox")).toBe(MCP_UI_RESOURCES.list);

    const readOnly = tools
      .filter((t) => (t as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint)
      .map((t) => t.name)
      .sort();
    expect(readOnly).toEqual(["get_item", "get_scout", "get_task", "list_items", "list_scouts", "list_tasks", "open_inbox", "wait_for_decision"]);

    const listed = await mcpCall("resources/list", {}, sessionId);
    const uris = ((listed.json.result?.resources ?? []) as Array<{ uri: string; mimeType: string }>)
      .filter((r) => r.mimeType === MCP_UI_MIME_TYPE)
      .map((r) => r.uri);
    expect(uris.sort()).toEqual([MCP_UI_RESOURCES.item, MCP_UI_RESOURCES.list].sort());

    for (const uri of uris) {
      const uiRes = await mcpCall("resources/read", { uri }, sessionId);
      const contents = (uiRes.json.result?.contents ?? []) as Array<{
        uri: string;
        mimeType: string;
        text: string;
        _meta?: { ui?: { csp?: unknown } };
      }>;
      expect(contents[0]?.uri).toBe(uri);
      expect(contents[0]?.mimeType).toBe(MCP_UI_MIME_TYPE);
      expect(contents[0]?.text).toContain("<!doctype html>");
      expect(contents[0]?._meta?.ui?.csp).toBeTruthy();
    }

    const alert = await mcpCall(
      "tools/call",
      {
        name: "record_alert",
        arguments: { title: "Disk full", summary: "Node 3 at 98%", dedupeKey: "test:disk" },
      },
      sessionId,
    );
    const alertResult = alert.json.result as {
      structuredContent?: { item?: { id: string } };
      _meta?: { ui?: { resourceUri?: string } };
    };
    expect(alertResult.structuredContent?.item?.id).toBeTruthy();
    expect(alertResult._meta?.ui?.resourceUri).toBe(MCP_UI_RESOURCES.item);

    const list = await mcpCall("tools/call", { name: "list_items", arguments: {} }, sessionId);
    const listResult = list.json.result as {
      structuredContent?: { items?: unknown[] };
      _meta?: { ui?: { resourceUri?: string } };
    };
    expect(listResult.structuredContent?.items?.length).toBe(1);
    expect(listResult._meta?.ui?.resourceUri).toBe(MCP_UI_RESOURCES.list);

    // The inbox holds what waits on the person: the firing alert, not the update.
    await mcpCall(
      "tools/call",
      { name: "record_update", arguments: { title: "Deploy done", summary: "v2 is live", dedupeKey: "test:deploy" } },
      sessionId,
    );
    const inbox = await mcpCall("tools/call", { name: "open_inbox", arguments: {} }, sessionId);
    const inboxResult = inbox.json.result as {
      structuredContent?: { items?: Array<{ id: string }>; view?: string };
      _meta?: { ui?: { resourceUri?: string } };
    };
    expect(inboxResult.structuredContent?.view).toBe("inbox");
    expect(inboxResult.structuredContent?.items?.map((i) => i.id)).toEqual([alertResult.structuredContent!.item!.id]);
    expect(inboxResult._meta?.ui?.resourceUri).toBe(MCP_UI_RESOURCES.list);
  });

  it("track_signal adds a signal to a pending watch and repeats idempotently, ignoring key case", async () => {
    const { sessionId } = await mcpCall("initialize", {});
    await mcpCall(
      "tools/call",
      { name: "save_scout", arguments: { name: "release", title: "Release", instructions: "Verify releases." } },
      sessionId,
    );
    const track = (key: string) =>
      mcpCall(
        "tools/call",
        {
          name: "track_signal",
          arguments: {
            scout: "release",
            watch: { key, title: "#812 Retry checkout" },
            signal: { name: "Checkout 5xx rate", expect: "below 0.5%" },
            requestedBy: "release-bot",
          },
        },
        sessionId,
      );
    type Tracked = {
      created: boolean;
      watchCreated: boolean;
      watch: { id: string; key: string; status: string; signals: { requestedBy: unknown }[] };
    };
    const first = (await track("pr:Acme/Shop#812")).json.result?.structuredContent as Tracked;
    expect(first.created).toBe(true);
    expect(first.watch).toMatchObject({ key: "pr:acme/shop#812", status: "pending" });
    expect(first.watch.signals[0]?.requestedBy).toEqual({ kind: "agent", name: "release-bot" });

    const again = (await track("pr:acme/shop#812")).json.result?.structuredContent as Tracked;
    expect(again.created).toBe(false);
    expect(again.watchCreated).toBe(false);
    expect(again.watch.id).toBe(first.watch.id);
    expect(again.watch.signals).toHaveLength(1);
  });

  it("pushes decision.resolved over MCP SSE stream and supports cursor-based events/poll", async () => {
    const init = await mcpCall("initialize", {});
    const sessionId = init.sessionId;

    // Record a decision via MCP tool
    const created = await mcpCall(
      "tools/call",
      {
        name: "record_decision",
        arguments: {
          title: "Approve production rollout",
          summary: "Enable feature flag for 100% of EU traffic",
          category: "deploy",
          severity: "P1",
          source: "release-manager",
          metadata: { region: "eu", percentage: 100 },
        },
      },
      sessionId,
    );
    const structured = created.json.result?.structuredContent as {
      itemId: string;
    };
    expect(structured.itemId).toBeTruthy();

    // Subscribe to decision.resolved in push mode
    const subRes = await mcpCall(
      "events/subscribe",
      {
        eventType: "decision.resolved",
        deliveryMode: "push",
        filter: { itemId: structured.itemId },
      },
      sessionId,
    );
    const subId = subRes.json.result?.subscriptionId as string;
    expect(subId).toBeTruthy();

    // Open SSE stream on GET /mcp
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/mcp`, {
      method: "GET",
      headers: { "mcp-session-id": sessionId },
      signal: sseController.signal,
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    // Read initial ": connected" comment
    await reader.read();

    // Resolve via Web UI REST endpoint
    const resolveRes = await fetch(
      `${baseUrl}/api/items/${structured.itemId}/resolve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "approved",
          note: "Ship it",
        }),
      },
    );
    expect(resolveRes.status).toBe(200);

    // Receive live push notification on SSE stream
    const { value } = await reader.read();
    const chunkText = decoder.decode(value);
    expect(chunkText).toContain("notifications/events/occurred");
    expect(chunkText).toContain("decision.resolved");
    expect(chunkText).toContain("Ship it");
    sseController.abort();

    // Also verify cursor-based events/poll from cursor 0
    const polled = await mcpCall(
      "events/poll",
      {
        eventType: "decision.resolved",
        afterCursor: 0,
        filter: { itemId: structured.itemId },
      },
      sessionId,
    );
    const events = (polled.json.result?.events ?? []) as Array<{
      cursor: number;
      payload: { action: string; note: string; resolvedVia: string };
    }>;
    expect(events).toHaveLength(1);
    expect(events[0]?.payload.action).toBe("approved");
    expect(events[0]?.payload.resolvedVia).toBe("ui");
  });

  it("sends signed decision.created and decision.resolved webhooks with their metadata", async () => {
    type Hook = { eventType: string; payload: Record<string, unknown> };
    const hooks: Hook[] = [];
    const secret = "advisor-secret";
    const receiver = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = await req.text();
        expect(req.headers.get("x-vector-signature-256")).toBe(`sha256=${await signWebhookPayload(secret, body)}`);
        hooks.push(JSON.parse(body) as Hook);
        return new Response("ok");
      },
    });
    const received = async (count: number) => {
      for (let i = 0; i < 100 && hooks.length < count; i++) await Bun.sleep(10);
      expect(hooks).toHaveLength(count);
    };
    try {
      const { sessionId } = await mcpCall("initialize", {});
      for (const eventType of ["decision.created", "decision.resolved"]) {
        const sub = await mcpCall(
          "events/subscribe",
          { eventType, deliveryMode: "webhook", webhookUrl: `http://127.0.0.1:${receiver.port}/`, webhookSecret: secret },
          sessionId,
        );
        expect(sub.json.result?.subscriptionId).toBeTruthy();
      }

      const record = () =>
        mcpCall(
          "tools/call",
          {
            name: "record_decision",
            arguments: {
              title: "Merge the fix?",
              summary: "The advisor could not settle it",
              category: "deploy",
              severity: "P1",
              dedupeKey: "merge-fix",
              source: "decision-advisor",
              metadata: { advisorReviewed: true },
            },
          },
          sessionId,
        );
      const created = await record();
      const { itemId } = created.json.result?.structuredContent as { itemId: string };
      await received(1);
      expect(hooks[0]).toMatchObject({
        eventType: "decision.created",
        payload: { itemId, status: "pending", source: "decision-advisor", metadata: { advisorReviewed: true } },
      });

      // A repeat of an open decision is not a new one: the next hook is the resolution.
      await record();
      await mcpCall(
        "tools/call",
        { name: "resolve_decision", arguments: { itemId, action: "approved", metadata: { resolvedBy: "decision-advisor" } } },
        sessionId,
      );
      await received(2);
      expect(hooks[1]).toMatchObject({
        eventType: "decision.resolved",
        payload: { itemId, resolvedVia: "mcp", resolutionMetadata: { resolvedBy: "decision-advisor" } },
      });
    } finally {
      receiver.stop(true);
    }
  });

  it("allows resolving via MCP resolve_decision tool and records resolvedVia=mcp", async () => {
    const init = await mcpCall("initialize", {});
    const sessionId = init.sessionId;

    const created = await mcpCall(
      "tools/call",
      {
        name: "record_decision",
        arguments: {
          title: "Increase worker quota",
          summary: "Scale max replicas from 10 to 20",
          category: "infra",
          severity: "P2",
        },
      },
      sessionId,
    );
    const { itemId } = created.json.result?.structuredContent as {
      itemId: string;
    };

    const resolved = await mcpCall(
      "tools/call",
      {
        name: "resolve_decision",
        arguments: {
          itemId,
          action: "approved",
          note: "Auto-approved per policy",
          expectedRevision: 1,
        },
      },
      sessionId,
    );
    const sc = resolved.json.result?.structuredContent as {
      resolution: { resolvedVia: string; action: string };
    };
    expect(sc.resolution.resolvedVia).toBe("mcp");
    expect(sc.resolution.action).toBe("approved");
  });

  it("records options with descriptions and multiSelect, and answers with optionIds and free text", async () => {
    const init = await mcpCall("initialize", {});
    const sessionId = init.sessionId;
    const created = await mcpCall(
      "tools/call",
      {
        name: "record_decision",
        arguments: {
          title: "Pick rollout regions",
          summary: "Stage one",
          bodyMd: "## Why\n\n| Region | Load |\n| --- | --- |\n| US | high |",
          multiSelect: true,
          options: [
            { id: "us", label: "US", description: "Most traffic", style: "primary" },
            { id: "eu", label: "EU" },
          ],
        },
      },
      sessionId,
    );
    const { item } = created.json.result?.structuredContent as {
      item: { id: string; multiSelect: boolean; options: Array<{ description?: string }> };
    };
    expect(item.multiSelect).toBe(true);
    expect(item.options[0]?.description).toBe("Most traffic");

    const resolved = await mcpCall(
      "tools/call",
      {
        name: "resolve_decision",
        arguments: { itemId: item.id, action: "answered", optionIds: ["eu", "us"], answer: "EU first" },
      },
      sessionId,
    );
    const sc = resolved.json.result?.structuredContent as {
      item: { status: string };
      resolution: { action: string; optionIds: string[]; answer: string };
    };
    expect(sc.item.status).toBe("answered");
    expect(sc.resolution).toMatchObject({ action: "answered", optionIds: ["us", "eu"], answer: "EU first" });
  });

  it("blocks record_decision until the person answers when waitSeconds is set", async () => {
    const init = await mcpCall("initialize", {});
    expect(init.json.result?.instructions).toBeString();

    const call = mcpCall(
      "tools/call",
      {
        name: "record_decision",
        arguments: {
          title: "Ship v2 to production",
          summary: "All checks green",
          category: "deploy",
          dedupeKey: "ship-v2",
          waitSeconds: 10,
        },
      },
      init.sessionId,
    );

    // Answer from the web UI once the decision exists.
    let itemId: string | undefined;
    for (let i = 0; i < 50 && !itemId; i++) {
      await Bun.sleep(10);
      itemId = (await store.listItems({ kind: "decision", limit: 10 }))[0]?.id;
    }
    const res = await fetch(`${baseUrl}/api/items/${itemId}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "denied", note: "Wait for the freeze to end" }),
    });
    expect(res.ok).toBe(true);

    const sc = (await call).json.result?.structuredContent as {
      status: string;
      timedOut: boolean;
      resolution: { note: string; resolvedVia: string };
    };
    expect(sc.status).toBe("denied");
    expect(sc.timedOut).toBe(false);
    expect(sc.resolution.note).toBe("Wait for the freeze to end");
    expect(sc.resolution.resolvedVia).toBe("ui");

    const again = await mcpCall(
      "tools/call",
      { name: "wait_for_decision", arguments: { itemId, timeoutSeconds: 1 } },
      init.sessionId,
    );
    expect((again.json.result?.structuredContent as { timedOut: boolean }).timedOut).toBe(false);
  });
});
