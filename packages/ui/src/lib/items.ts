import type { ItemStatus, Severity, VectorItem } from "@vector/shared";
import { humanize, timeAgo } from "./format.ts";

const SEVERITY_RANK: Record<Severity, number> = { P0: 0, P1: 1, P2: 2, info: 3 };

/** Items that wait on the person right now. */
export function needsYou(item: VectorItem): boolean {
  return (
    (item.kind === "decision" && item.status === "pending") ||
    (item.kind === "alert" && item.status === "firing")
  );
}

/** Items the person has seen and set aside. */
export function onHold(item: VectorItem): boolean {
  return (
    (item.kind === "decision" && item.status === "held") ||
    (item.kind === "alert" && item.status === "acknowledged")
  );
}

/** Most severe first; within a severity, the item that waited longest first. */
export function byUrgency(a: VectorItem, b: VectorItem): number {
  const rank = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (rank !== 0) return rank;
  return a.createdAt.localeCompare(b.createdAt);
}

export function priority(
  severity: Severity,
): { text: string; urgent: boolean } | null {
  if (severity === "P0") return { text: "Urgent", urgent: true };
  if (severity === "P1") return { text: "High priority", urgent: false };
  return null;
}

const NOUN: Record<VectorItem["kind"], string> = {
  decision: "request",
  alert: "alert",
  update: "update",
};

/** A plain sentence about where an item came from and when. */
export function describeOrigin(item: VectorItem, now = Date.now()): string {
  const noun = NOUN[item.kind];
  const generic = ["general", item.kind, noun].includes(item.category);
  const what = generic ? humanize(noun) : `${humanize(item.category)} ${noun}`;
  const from = item.source ? ` from ${item.source}` : "";
  let sentence = `${what}${from}, ${timeAgo(item.createdAt, now)}`;
  if (item.occurrenceCount > 1) {
    sentence += `, seen ${item.occurrenceCount} times`;
  }
  return `${sentence}.`;
}

const OUTCOME: Partial<Record<ItemStatus, string>> = {
  approved: "Approved",
  answered: "Answered",
  denied: "Denied",
  held: "On hold",
  withdrawn: "Withdrawn by the agent",
  acknowledged: "Acknowledged",
  resolved: "Resolved",
  silenced: "Silenced",
  archived: "Archived",
};

export function outcomeLabel(status: ItemStatus): string {
  return OUTCOME[status] ?? humanize(status);
}
