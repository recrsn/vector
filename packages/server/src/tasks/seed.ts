import type { Kysely } from "kysely";
import { StartTaskInputSchema } from "@vector/shared";
import type { Database } from "../db/types.ts";
import type { TaskStore } from "./store.ts";

const PR = "https://github.com/example/shop/pull";

/** Demo tasks, one for each state a task can be in. */
export async function seedDemoTasks(tasks: TaskStore, db: Kysely<Database>): Promise<void> {
  if ((await tasks.listTasks({ limit: 1 })).total > 0) return;
  const start = (input: Record<string, unknown>) => tasks.startTask(StartTaskInputSchema.parse(input));

  await start({
    key: "task:shop/search-index",
    title: "Move product search to the new index",
    goal: "Every search request reads the new index, and the old index is deleted.",
    owner: "search-stream",
    threadUrl: "https://example.com/threads/search",
    phases: [
      { key: "build", title: "Build the new index" },
      { key: "shadow", title: "Compare results in shadow mode" },
      { key: "switch", title: "Send all reads to the new index" },
      { key: "cleanup", title: "Delete the old index" },
    ],
    links: [{ label: "Plan: search index move", url: "https://example.com/plans/search-index" }],
  });
  await tasks.updateTask("task:shop/search-index", {
    phases: [
      {
        key: "build",
        status: "done",
        result: "The index holds all 48,210 products and updates within 5 seconds of a change.",
        links: [{ label: "PR #301: Build the product index", url: `${PR}/301` }],
      },
      { key: "shadow", status: "active", links: [{ label: "PR #318: Shadow search reads", url: `${PR}/318` }] },
    ],
    note: "Shadow reads run for 10 % of requests.",
    by: "search-stream",
  });

  await start({
    key: "task:shop/admin-upgrade",
    title: "Upgrade the admin app",
    goal: "Every admin page runs on the new framework version, and the old one is removed.",
    owner: "admin-stream",
    phases: [
      { key: "audit", title: "List pages that need changes" },
      { key: "pages", title: "Move the pages" },
      { key: "remove", title: "Remove the old version" },
    ],
  });
  await tasks.updateTask("task:shop/admin-upgrade", {
    phases: [
      { key: "audit", status: "done", result: "34 of 60 pages need changes." },
      { key: "pages", status: "active", result: "21 of 34 pages moved.", links: [{ label: "PR #287: Move the order pages", url: `${PR}/287` }] },
    ],
    by: "admin-stream",
  });
  // Make it look forgotten.
  const old = new Date(Date.now() - 9 * 86_400_000).toISOString();
  await db.updateTable("tasks").set({ created_at: old, updated_at: old }).where("key", "=", "task:shop/admin-upgrade").execute();

  await start({
    key: "task:shop/eu-store",
    title: "Move the EU store to its own region",
    goal: "EU shoppers are served from the EU region only.",
    owner: "infra-stream",
    phases: [{ title: "Copy the data" }, { title: "Move traffic" }, { title: "Close the old store" }],
  });
  await tasks.updateTask("task:shop/eu-store", {
    status: "paused",
    note: "Waits for the job scheduler decision.",
    resumeAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    by: "infra-stream",
  });

  await start({
    key: "task:shop/image-formats",
    title: "Serve smaller product images",
    goal: "Product pages load images in modern formats at the right size.",
    owner: "web-stream",
    phases: [
      { key: "webp", title: "Serve WebP" },
      { key: "sizes", title: "Resize for each screen" },
      { key: "avif", title: "Serve AVIF" },
    ],
  });
  await tasks.updateTask("task:shop/image-formats", {
    phases: [
      { key: "webp", status: "done", result: "All product images are served as WebP. Image bytes fell by 38 %." },
      { key: "sizes", status: "done", result: "Pages pick one of 4 sizes." },
    ],
    status: "stopped",
    note: "AVIF saves only 3 % more, so it is not worth the build time.",
    by: "web-stream",
  });

  await start({
    key: "task:shop/checkout-retries",
    title: "Retry failed card payments",
    goal: "A failed card payment is retried once without a second charge.",
    owner: "payments-stream",
    phases: [{ key: "keys", title: "Add idempotency keys" }, { key: "retry", title: "Turn on the retry" }],
  });
  await tasks.updateTask("task:shop/checkout-retries", {
    phases: [
      { key: "keys", status: "done", result: "Every charge request carries a key.", links: [{ label: "PR #295: Payment keys", url: `${PR}/295` }] },
      { key: "retry", status: "done", result: "Retries recovered 212 orders in the first day. No double charges.", links: [{ label: "PR #299: Retry payments", url: `${PR}/299` }] },
    ],
    by: "payments-stream",
  });
}
