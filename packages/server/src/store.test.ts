import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createDatabase, type DbContext } from "./db/client.ts";
import { VectorError, VectorStore } from "./store.ts";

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
        action: "custom",
        optionId: "refund-and-resend",
        note: "Proceed after checking the order",
        expectedRevision: 1,
      },
      "ui",
    );

    expect(resolved.item.status).toBe("approved");
    expect(resolved.resolution.resolvedVia).toBe("ui");
    expect(resolved.resolution.optionId).toBe("refund-and-resend");
    expect(resolved.mcpEvent.eventType).toBe("decision.resolved");
    expect(resolved.mcpEvent.cursor).toBeGreaterThan(0);

    const polled = await store.pollMcpEvents({
      eventType: "decision.resolved",
      afterCursor: 0,
      filter: { category: "billing" },
    });
    expect(polled.events).toHaveLength(1);
    expect(polled.events[0]?.payload.optionId).toBe("refund-and-resend");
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
    expect(events.events).toHaveLength(1);
    expect(events.events[0]?.payload.status).toBe("resolved");
  });
});
