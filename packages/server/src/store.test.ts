import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createDatabase, type DbContext } from "./db/client.ts";
import { type StoreChangeEvent, VectorError, VectorStore } from "./store.ts";

describe("VectorStore (Kysely + bun:sqlite)", () => {
  let ctx: DbContext;
  let store: VectorStore;

  beforeEach(async () => {
    ctx = await createDatabase(":memory:");
    store = new VectorStore(ctx.db);
  });

  afterEach(async () => {
    await ctx.close();
  });

  it("records and deduplicates decisions with arbitrary metadata and links", async () => {
    const first = await store.recordDecision({
      title: "Release EU store move",
      summary: "Turn on the new scheduler for the EU store",
      category: "deploy",
      severity: "P1",
      source: "release-bot",
      dedupeKey: "deploy:eu-store-move",
      links: [{ label: "Ticket", url: "https://example.com/tickets/42" }],
      metadata: { targetEnv: "eu-1", trainOnly: false },
    });

    expect(first.deduplicated).toBe(false);
    expect(first.item.status).toBe("pending");
    expect(first.item.occurrenceCount).toBe(1);
    expect(first.item.revision).toBe(1);
    expect(first.item.category).toBe("deploy");

    const second = await store.recordDecision({
      title: "Release EU store move",
      summary: "Turn on the new scheduler for the EU store (updated checklist)",
      category: "deploy",
      severity: "P1",
      source: "release-bot",
      dedupeKey: "deploy:eu-store-move",
      metadata: { prerequisitesVerified: true },
    });

    expect(second.deduplicated).toBe(true);
    expect(second.item.id).toBe(first.item.id);
    expect(second.item.occurrenceCount).toBe(2);
    expect(second.item.revision).toBe(2);
    expect(second.item.metadata).toEqual({
      targetEnv: "eu-1",
      trainOnly: false,
      prerequisitesVerified: true,
    });
  });

  it("resolves decisions, enforces expectedRevision, and appends cursor-backed MCP events", async () => {
    const { item } = await store.recordDecision({
      title: "Authorize a duplicate-charge refund",
      summary: "Refund the second charge and resend the receipt",
      category: "billing",
      severity: "P1",
      source: "payments-team",
      options: [
        { id: "refund-and-resend", label: "Refund & Resend", style: "primary" },
        { id: "review-only", label: "Keep for manual review", style: "neutral" },
      ],
    });

    await expect(
      store.resolveDecision(
        {
          itemId: item.id,
          action: "approved",
          expectedRevision: 99,
        },
        "mcp",
      ),
    ).rejects.toThrow(VectorError);

    const resolved = await store.resolveDecision(
      {
        itemId: item.id,
        action: "answered",
        optionIds: ["refund-and-resend"],
        note: "Proceed after checking the order",
        expectedRevision: 1,
      },
      "ui",
    );

    expect(resolved.item.status).toBe("answered");
    expect(resolved.resolution.resolvedVia).toBe("ui");
    expect(resolved.resolution.optionIds).toEqual(["refund-and-resend"]);
    expect(resolved.resolution.answer).toBeNull();
    expect(resolved.mcpEvent.eventType).toBe("decision.resolved");
    expect(resolved.mcpEvent.cursor).toBeGreaterThan(0);

    const polled = await store.pollMcpEvents({
      eventType: "decision.resolved",
      afterCursor: 0,
      filter: { category: "billing" },
    });
    expect(polled.events).toHaveLength(1);
    expect(polled.events[0]?.payload.optionIds).toEqual(["refund-and-resend"]);
    expect(polled.events[0]?.payload.choices).toEqual(["Refund & Resend"]);
  });

  it("takes several choices on multi-select decisions, in option order", async () => {
    const { item } = await store.recordDecision({
      title: "Which regions get the canary?",
      summary: "Pick the regions for stage one",
      category: "deploy",
      severity: "P2",
      multiSelect: true,
      options: [
        { id: "us", label: "US", description: "Largest traffic" },
        { id: "eu", label: "EU" },
        { id: "ap", label: "AP" },
      ],
    });
    expect(item.multiSelect).toBe(true);
    expect(item.options[0]?.description).toBe("Largest traffic");

    const res = await store.resolveDecision(
      { itemId: item.id, action: "answered", optionIds: ["ap", "us"], answer: "  and skip ap-south  " },
      "ui",
    );
    expect(res.resolution.optionIds).toEqual(["us", "ap"]);
    expect(res.resolution.answer).toBe("and skip ap-south");
    expect(res.mcpEvent.payload.choices).toEqual(["US", "AP"]);
  });

  it("accepts a free-text answer on any decision and rejects bad answers", async () => {
    const plain = await store.recordDecision({
      title: "Ship it?",
      summary: "Release 4.2",
      category: "deploy",
      severity: "P2",
    });
    const own = await store.resolveDecision(
      { itemId: plain.item.id, action: "answered", answer: "Ship on Monday instead" },
      "ui",
    );
    expect(own.item.status).toBe("answered");
    expect(own.resolution.optionIds).toEqual([]);
    expect(own.resolution.answer).toBe("Ship on Monday instead");

    const single = await store.recordDecision({
      title: "Pick one",
      summary: "Single choice",
      category: "general",
      severity: "P2",
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    });
    const bad = [
      { action: "answered" as const },
      { action: "answered" as const, answer: "   " },
      { action: "answered" as const, optionIds: ["a", "b"] },
      { action: "answered" as const, optionIds: ["zzz"] },
      { action: "approved" as const, optionIds: ["a"] },
      { action: "denied" as const, answer: "no" },
    ];
    for (const input of bad) {
      await expect(
        store.resolveDecision({ itemId: single.item.id, ...input }, "mcp"),
      ).rejects.toThrow(VectorError);
    }
  });

  it("deduplicates firing alerts and emits alert.updated when resolved", async () => {
    const first = await store.recordAlert({
      title: "Card payment retries above limit",
      summary: "Retries passed the limit again after a recovery",
      category: "alert",
      severity: "P1",
      state: "firing",
      source: "alert-bot",
      dedupeKey: "monitor:card-retries",
    });

    const second = await store.recordAlert({
      title: "Card payment retries above limit",
      summary: "Still firing on check #2",
      category: "alert",
      severity: "P1",
      state: "firing",
      source: "alert-bot",
      dedupeKey: "monitor:card-retries",
    });

    expect(second.deduplicated).toBe(true);
    expect(second.item.occurrenceCount).toBe(2);

    const resolved = await store.recordAlert({
      title: "Card payment retries above limit",
      summary: "Recovered (2 OK checks)",
      category: "alert",
      severity: "P1",
      state: "resolved",
      source: "alert-bot",
      dedupeKey: "monitor:card-retries",
    });

    expect(resolved.item.status).toBe("resolved");
    const events = await store.pollMcpEvents({
      eventType: "alert.updated",
      afterCursor: 0,
    });
    // Created, then resolved; the repeat firing report emits nothing.
    expect(events.events.map((e) => [e.payload.previousStatus, e.payload.status])).toEqual([
      [null, "firing"],
      ["firing", "resolved"],
    ]);
    expect(events.events[0]?.payload).toMatchObject({
      itemId: first.item.id,
      dedupeKey: "monitor:card-retries",
      title: "Card payment retries above limit",
      summary: "Retries passed the limit again after a recovery",
      severity: "P1",
      previousSeverity: null,
      source: "alert-bot",
      links: [],
      metadata: {},
    });
  });

  it("emits alert.updated when a report changes the severity", async () => {
    const report = (severity: "P0" | "P1", summary: string) =>
      store.recordAlert({
        title: "Queue backlog",
        summary,
        category: "alert",
        severity,
        state: "firing",
        source: "scout",
        dedupeKey: "queue:backlog",
      });
    await report("P1", "Backlog at 5k");
    await report("P1", "Backlog at 6k");
    await report("P0", "Backlog at 50k");

    const { events } = await store.pollMcpEvents({ eventType: "alert.updated", afterCursor: 0 });
    expect(events).toHaveLength(2);
    expect(events[1]?.payload).toMatchObject({
      status: "firing",
      previousStatus: "firing",
      severity: "P0",
      previousSeverity: "P1",
      summary: "Backlog at 50k",
    });
  });

  it("keeps one alert per key with a timeline, and reopens it when it fires again", async () => {
    const base = {
      title: "Disk 91% on db-3",
      summary: "Free space is low",
      category: "alert",
      severity: "P2" as const,
      state: "firing" as const,
      dedupeKey: "disk:db-3",
    };
    const reopenedEvents: boolean[] = [];
    store.onChange((c) => {
      if (c.reopened) reopenedEvents.push(true);
    });

    const first = await store.recordAlert(base);
    await store.recordAlert({ ...base, title: "Disk 96% on db-3", severity: "P1", bodyMd: "Grows 2% an hour." });
    await store.updateItem({ itemId: first.item.id, status: "acknowledged", note: "Looking" }, "ui");
    await store.recordAlert({ ...base, state: "resolved", summary: "Back to 70%" });
    const again = await store.recordAlert({ ...base, summary: "Full again" });

    expect(again.item.id).toBe(first.item.id);
    expect(again.reopened).toBe(true);
    expect(again.item.status).toBe("firing");
    expect(reopenedEvents).toHaveLength(1);

    const detail = await store.getItem({ itemId: first.item.id });
    const timeline = detail?.timeline ?? [];
    expect(timeline.map((e) => [e.kind, e.actor, e.status])).toEqual([
      ["report", "source", "firing"],
      ["report", "source", "firing"],
      ["status", "ui", "acknowledged"],
      ["report", "source", "resolved"],
      ["report", "source", "firing"],
    ]);
    expect(timeline[1]?.changes).toEqual(["title", "bodyMd", "severity"]);
    expect(timeline[1]?.bodyMd).toBe("Grows 2% an hour.");
    expect(timeline[2]?.note).toBe("Looking");
    expect(timeline[2]?.previousStatus).toBe("firing");
    expect(timeline[4]?.summary).toBe("Full again");

    // Repeats with nothing new (metadata is not shown) fold into one entry.
    await store.recordAlert({ ...base, summary: "Full again", metadata: { used: 97 } });
    await store.recordAlert({ ...base, summary: "Full again", metadata: { used: 98 } });
    await store.recordAlert({ ...base, summary: "Full again", metadata: { used: 98 } });
    const folded = (await store.getItem({ itemId: first.item.id }))?.timeline ?? [];
    expect(folded).toHaveLength(6);
    expect(folded[5]?.repeats).toBe(3);
    expect(folded[5]?.metadata).toEqual({ used: 98 });
    expect((await store.getItem({ itemId: first.item.id }))?.occurrenceCount).toBe(7);

    await expect(
      store.updateItem({ itemId: first.item.id, status: "archived" }, "ui"),
    ).rejects.toBeInstanceOf(VectorError);
  });

  it("closes an alert as a false alarm and lists the alerts people closed, newest first", async () => {
    const changes: StoreChangeEvent[] = [];
    store.onChange((c) => changes.push(c));
    const alert = (key: string) =>
      store.recordAlert({ title: `Alert ${key}`, summary: "s", category: "scout", severity: "P2", state: "firing", source: "scout:prod", dedupeKey: `scout:prod:${key}` });
    const a = (await alert("a")).item;
    const b = (await alert("b")).item;
    await alert("c");
    await store.recordAlert({ title: "Other", summary: "s", category: "scout", severity: "P2", state: "firing", source: "scout:other", dedupeKey: "o" });

    const { item, mcpEvent } = await store.updateItem({ itemId: a.id, status: "resolved", reason: "false_alarm", note: " Retries during deploy " }, "ui");
    expect(item.status).toBe("resolved");
    expect(mcpEvent?.payload).toMatchObject({ status: "resolved", reason: "false_alarm", note: "Retries during deploy", resolvedVia: "ui" });
    expect(changes.at(-1)).toMatchObject({ type: "item.updated", reason: "false_alarm" });
    const detail = await store.getItem({ itemId: a.id });
    expect(detail?.timeline?.at(-1)).toMatchObject({ kind: "status", actor: "ui", reason: "false_alarm", note: "Retries during deploy" });
    expect(detail?.latestResolution).toMatchObject({ action: "resolved", reason: "false_alarm" });
    expect((await store.listLedger())[0]).toMatchObject({ itemId: a.id, reason: "false_alarm" });

    await store.updateItem({ itemId: b.id, status: "silenced" }, "mcp");
    // The scout raises the false alarm again: it stays listed, firing now.
    await alert("a");
    const closed = await store.closedAlerts("scout:prod");
    expect(closed.map((c) => [c.dedupeKey, c.status, c.closedAs, c.closedBy, c.reason])).toEqual([
      ["scout:prod:b", "silenced", "silenced", "mcp", null],
      ["scout:prod:a", "firing", "resolved", "ui", "false_alarm"],
    ]);
    expect(await store.closedAlerts("scout:prod", 1)).toHaveLength(1);
    // A person who reopens a closed alert takes back the closure.
    await store.updateItem({ itemId: b.id, status: "firing" }, "ui");
    expect((await store.closedAlerts("scout:prod")).map((c) => c.dedupeKey)).toEqual(["scout:prod:a"]);

    // A reason goes only with closing an alert.
    await expect(store.updateItem({ itemId: b.id, status: "acknowledged", reason: "false_alarm" }, "ui")).rejects.toBeInstanceOf(VectorError);
    await expect(store.updateItem({ itemId: a.id, reason: "false_alarm" }, "ui")).rejects.toBeInstanceOf(VectorError);
    const { item: update } = await store.recordUpdate({ title: "Deployed", summary: "v2", category: "update", severity: "info" });
    await expect(store.updateItem({ itemId: update.id, status: "archived", reason: "false_alarm" }, "ui")).rejects.toBeInstanceOf(VectorError);
  });

  it("waits for a decision until it is answered, times out, or is aborted", async () => {
    const { item } = await store.recordDecision({
      title: "Rotate signing key",
      summary: "Rotate the webhook signing key today",
      category: "security",
      severity: "P1",
    });

    const timedOut = await store.waitForDecision(item.id, 30);
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.item.status).toBe("pending");

    const controller = new AbortController();
    const aborted = store.waitForDecision(item.id, 5_000, controller.signal);
    controller.abort();
    expect((await aborted).timedOut).toBe(true);

    const waiting = store.waitForDecision(item.id, 5_000);
    await store.resolveDecision(
      { itemId: item.id, action: "approved", note: "Do it after 18:00" },
      "ui",
    );
    const answered = await waiting;
    expect(answered.timedOut).toBe(false);
    expect(answered.item.status).toBe("approved");
    expect(answered.item.latestResolution?.note).toBe("Do it after 18:00");

    // Already answered: returns at once.
    const again = await store.waitForDecision(item.id, 5_000);
    expect(again.timedOut).toBe(false);
  });

  it("refuses to wait on items that are not decisions", async () => {
    const { item } = await store.recordUpdate({ title: "Deployed", summary: "v2 is live", category: "update", severity: "info" });
    await expect(store.waitForDecision(item.id, 10)).rejects.toBeInstanceOf(VectorError);
  });
});
