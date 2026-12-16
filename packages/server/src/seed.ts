import type { VectorStore } from "./store.ts";

export async function seedDemoData(store: VectorStore): Promise<void> {
  const existing = await store.listItems({ limit: 1 });
  if (existing.length > 0) return;

  await store.recordDecision({
    title: "EU Store Move — Turn On the New Job Scheduler",
    summary:
      "Move the EU store's nightly jobs to the new scheduler. The migrations are applied and the old jobs are paused.",
    bodyMd:
      "- Target: EU store (`eu-1`)\n- Scope: Set `NEW_SCHEDULER=true` on the jobs worker\n- Rollback: Revert the flag and deploy again",
    category: "deploy",
    severity: "P1",
    source: "release-bot",
    dedupeKey: "demo:deploy:eu-store-move",
    links: [
      { label: "Release Notes", url: "https://github.com/example/shop/pull/812" },
      { label: "Dashboard", url: "https://monitoring.example.com" },
    ],
    metadata: {
      region: "eu-1",
      trainOnly: false,
      prerequisitesVerified: true,
      watcher: "release-watch",
    },
  });

  await store.recordDecision({
    title: "Refund Duplicate Charge & Resend the Receipt",
    summary:
      "A customer paid twice for one order; the receipt email failed 5 times.",
    category: "billing",
    severity: "P1",
    source: "payments-team",
    dedupeKey: "demo:billing:duplicate-charge",
    options: [
      {
        id: "refund-and-resend",
        label: "Refund & Resend Receipt",
        style: "primary",
      },
      {
        id: "dry-run-only",
        label: "Dry-Run Count Only",
        style: "neutral",
      },
      {
        id: "deny",
        label: "Deny & Escalate",
        style: "danger",
      },
    ],
    metadata: {
      orderId: "order-1042",
      eventId: "evt_demo_42",
      failedAttempts: 5,
    },
  });

  await store.recordDecision({
    title: "Approve a Shorter Product Page Cache",
    summary:
      "Cut the product page cache from 1 hour to 5 minutes so price changes show sooner. Database load rises a little.",
    category: "ops",
    severity: "P1",
    source: "search-team",
    dedupeKey: "demo:ops:page-cache",
    metadata: {
      blastRadius: "Product pages only",
      ttlSeconds: 300,
    },
  });

  await store.recordAlert({
    title: "Card Payment Retries Above Limit",
    summary:
      "Card payments needed a retry in 6% of orders over the last 10 minutes. The limit is 2%.",
    category: "alert",
    severity: "P1",
    state: "firing",
    source: "alert-bot",
    dedupeKey: "demo:alert:card-retries",
    links: [{ label: "Monitor", url: "https://monitoring.example.com/monitors/1001" }],
    metadata: {
      monitorId: "1001",
      region: "us-1",
    },
  });

  // Simulate a duplicate occurrence so dedupe badge is visible
  await store.recordAlert({
    title: "Card Payment Retries Above Limit",
    summary:
      "Retries are still at 5% of orders on the next check. The limit is 2%.",
    category: "alert",
    severity: "P1",
    state: "firing",
    source: "alert-bot",
    dedupeKey: "demo:alert:card-retries",
    metadata: {
      monitorId: "1001",
      region: "us-1",
    },
  });

  await store.recordUpdate({
    title: "Checkout Is Healthy Again",
    summary:
      "Checkout passed two checks in a row. No orders were lost.",
    category: "milestone",
    severity: "info",
    source: "alert-bot",
    dedupeKey: "demo:update:checkout-recovered",
    metadata: {
      monitorId: "1002",
      okChecks: 2,
    },
  });
}
