import type { VectorStore } from "./store.ts";

export async function seedDemoData(store: VectorStore): Promise<void> {
  const existing = await store.listItems({ limit: 1 });
  if (existing.length > 0) return;

  await store.recordDecision({
    title: "EU Store Move — Turn On the New Job Scheduler",
    summary:
      "Move the EU store's nightly jobs to the new scheduler. The migrations are applied and the old jobs are paused.",
    bodyMd: [
      "## What changes",
      "",
      "The EU store starts its own nightly jobs. Today one shared scheduler starts them for every store.",
      "",
      "- **Target:** EU store (`eu-1`)",
      "- **Flag:** `NEW_SCHEDULER=true` on the jobs worker",
      "- **Rollback:** revert the flag and deploy again (about 5 min)",
      "",
      "## Checks done",
      "",
      "- [x] Schema migrations applied",
      "- [x] Old jobs paused",
      "- [ ] Trial run of one job (starts after approval)",
      "",
      "| Signal | Before | Expected |",
      "| --- | ---: | ---: |",
      "| Job start delay p95 | 30 s | < 5 s |",
      "| Duplicate runs / day | 2 | 0 |",
      "",
      "> Risk is low. The worst case is one late stock report, which the next run catches.",
    ].join("\n"),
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
        label: "Refund and resend",
        description: "Refunds the second charge, then sends the receipt once more. Settles the order now.",
        style: "primary",
      },
      {
        id: "dry-run-only",
        label: "Dry run only",
        description: "Shows the charge that would be refunded. Changes nothing.",
      },
      {
        id: "deny",
        label: "Escalate to payments on-call",
        description: "Leaves both charges in place and pages a person.",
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
    title: "Which stores get the new search first?",
    summary: "Stage one of the search rollout. Pick one or more stores.",
    bodyMd:
      "Each store runs the new search for **2 hours** before the next stage. The US store has the most visitors, so it shows results fastest.",
    category: "deploy",
    severity: "P2",
    source: "search-team",
    dedupeKey: "demo:deploy:search-rollout-stores",
    multiSelect: true,
    options: [
      { id: "us", label: "US store", description: "Most visitors. Fastest signal.", style: "primary" },
      { id: "eu", label: "EU store", description: "Few visitors. Safest place to start." },
      { id: "in", label: "India store", description: "New store. No baseline yet." },
    ],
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
