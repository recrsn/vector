import { ScoutInputSchema } from "@vector/shared";
import type { ScoutStore } from "./scouts/store.ts";
import type { VectorStore } from "./store.ts";

/** Demo scouts start off, so demo mode never starts a real run. */
async function seedDemoScouts(scouts: ScoutStore): Promise<void> {
  if ((await scouts.listScouts()).length > 0) return;
  const release = await scouts.createScout(
    ScoutInputSchema.parse({
      name: "release-watch",
      title: "Release watch",
      description: "Watches the shop's releases and flags regressions after each deploy.",
      instructions: [
        "Watch the shop's releases.",
        "",
        "1. Read the latest deploys and their error rates.",
        "2. Compare the error rate with the baseline in your state.",
        "3. Raise an alert when the 5xx rate is more than twice the baseline for 10 minutes.",
        "4. Keep the notebook's **Current picture** section true.",
      ].join("\n"),
      triggers: [{ kind: "interval", everyMinutes: 30 }, { kind: "webhook" }],
      enabled: false,
    }),
  );
  await scouts.setState(release.id, { baseline5xxRate: 0.0021, lastDeploy: "shop@2026.12.17-3" });
  await scouts.writeNotebook(
    release.id,
    [
      "## Current picture",
      "",
      "- **Last deploy:** `shop@2026.12.17-3`, 17 Dec, healthy.",
      "- **5xx baseline:** 0.21 % (7-day median).",
      "- **Open risks:** EU scheduler move waits on a decision.",
      "",
      "## Watch list",
      "",
      "- [ ] Confirm the scheduler move after approval.",
      "- [x] Checkout monitor recovered (17 Dec).",
    ].join("\n"),
    { note: "Demo notebook" },
  );
  await scouts.createScout(
    ScoutInputSchema.parse({
      name: "alert-triage",
      title: "Alert triage",
      description: "Reads each new P0 or P1 alert and writes what it found into the alert's context.",
      instructions: "When an alert fires, find its likely cause and record an update with the evidence.",
      triggers: [{ kind: "event", changes: ["created"], itemKinds: ["alert"], severities: ["P0", "P1"] }],
      enabled: false,
    }),
  );
}

export async function seedDemoData(store: VectorStore, scouts: ScoutStore): Promise<void> {
  await seedDemoScouts(scouts);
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

  // A disk alert that grows worse, is acknowledged, recovers, and fires again.
  const disk = {
    category: "capacity",
    source: "infra-watch",
    dedupeKey: "demo:alert:disk-db3",
    links: [{ label: "Dashboard", url: "https://grafana.example.com/d/db-3" }],
  };
  const first = await store.recordAlert({
    ...disk,
    title: "Disk 88% on db-3",
    summary: "Data volume on db-3 passed the 85% warning line.",
    severity: "P2",
    state: "firing",
    metadata: { host: "db-3", usedPercent: 88 },
  });
  // Three checks with nothing new: the timeline folds them into one row.
  for (let check = 0; check < 3; check++) {
    await store.recordAlert({
      ...disk,
      title: "Disk 88% on db-3",
      summary: "Data volume on db-3 passed the 85% warning line.",
      severity: "P2",
      state: "firing",
      metadata: { host: "db-3", usedPercent: 88 },
    });
  }
  await store.recordAlert({
    ...disk,
    title: "Disk 94% on db-3",
    summary: "Usage grows about 2% an hour. Full in roughly 3 hours at this rate.",
    bodyMd: [
      "## Biggest growth",
      "",
      "| Table | Growth / h |",
      "| --- | ---: |",
      "| `audit_log` | 1.4 GB |",
      "| `job_runs` | 0.3 GB |",
      "",
      "The `audit_log` retention job has not run since 02:00.",
    ].join("\n"),
    severity: "P1",
    state: "firing",
    metadata: { host: "db-3", usedPercent: 94 },
  });
  await store.updateItem(
    { itemId: first.item.id, status: "acknowledged", note: "Restarting the retention job now." },
    "ui",
  );
  await store.recordAlert({
    ...disk,
    title: "Disk 71% on db-3",
    summary: "Retention job ran and freed 40 GB. Usage is back under the warning line.",
    severity: "P2",
    state: "resolved",
    metadata: { host: "db-3", usedPercent: 71 },
  });
  await store.recordAlert({
    ...disk,
    title: "Disk 87% on db-3",
    summary: "Usage passed the warning line again. The retention job failed on its next run.",
    severity: "P1",
    state: "firing",
    metadata: { host: "db-3", usedPercent: 87 },
  });

  // A noisy alert someone silenced.
  const flaky = await store.recordAlert({
    title: "Synthetic login check flapping",
    summary: "The EU login check fails about once an hour, then passes.",
    category: "synthetics",
    severity: "P2",
    state: "firing",
    source: "uptime-bot",
    dedupeKey: "demo:alert:login-flap",
  });
  await store.updateItem(
    { itemId: flaky.item.id, status: "silenced", note: "Known probe issue in eu-west1. Vendor ticket open." },
    "ui",
  );

  // A short alert that resolved on its own.
  await store.recordAlert({
    title: "Queue lag above 30 s on email-jobs",
    summary: "Consumer lag reached 42 s during the nightly batch.",
    category: "alert",
    severity: "P2",
    state: "firing",
    source: "alert-bot",
    dedupeKey: "demo:alert:queue-lag",
  });
  await store.recordAlert({
    title: "Queue lag above 30 s on email-jobs",
    summary: "Lag is back to 2 s after the batch finished.",
    category: "alert",
    severity: "P2",
    state: "resolved",
    source: "alert-bot",
    dedupeKey: "demo:alert:queue-lag",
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
