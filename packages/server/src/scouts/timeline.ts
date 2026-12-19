import { type Scout, type ScoutTimelineEvent, scoutSource } from "@vector/shared";
import type { VectorStore } from "../store.ts";
import type { ScoutStore } from "./store.ts";

/**
 * What happened to a scout, newest first: its runs, notebook revisions, the
 * events it logged, and the items it raised. Each alert contributes one event per timeline entry,
 * so a fire and its resolve show as two events.
 */
export async function scoutTimeline(store: VectorStore, scouts: ScoutStore, scout: Scout, limit = 50): Promise<ScoutTimelineEvent[]> {
  const [runs, revisions, logged, items] = await Promise.all([
    scouts.listRuns(scout.id, limit),
    scouts.listRevisions(scout.id, limit),
    scouts.watches.listEvents(scout.id, limit),
    store.listItems({ source: scoutSource(scout.name), limit }),
  ]);
  const alerts = await Promise.all(items.filter((i) => i.kind === "alert").map((i) => store.getItem({ itemId: i.id })));
  const events: ScoutTimelineEvent[] = [
    ...runs.map((run) => ({ type: "run" as const, at: run.queuedAt, run })),
    ...revisions.map((r) => ({ type: "notebook" as const, at: r.createdAt, revision: r.revision, runId: r.runId, note: r.note })),
    ...logged.map((event) => ({ type: "event" as const, at: event.createdAt, event })),
    ...alerts.flatMap((a) => (a?.timeline ?? []).map((entry) => ({ type: "alert" as const, at: entry.createdAt, item: a!, entry }))),
    ...items
      .filter((i) => i.kind !== "alert")
      .map((item) => ({ type: item.kind as "update" | "decision", at: item.createdAt, item })),
  ];
  return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
