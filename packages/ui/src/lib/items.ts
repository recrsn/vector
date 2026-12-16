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

/**
 * Decisions the person put on hold. Acknowledged alerts are not on hold:
 * someone is working on them, and the Alerts page lists them.
 */
export function onHold(item: VectorItem): boolean {
  return item.kind === "decision" && item.status === "held";
}

/** Most severe first; within a severity, the item that waited longest first. */
export function byUrgency(a: VectorItem, b: VectorItem): number {
  const rank = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (rank !== 0) return rank;
  return a.createdAt.localeCompare(b.createdAt);
}

export interface PriorityInfo {
  /** Short code shown in the badge, e.g. "P1". */
  code: string;
  /** Plain word, e.g. "High". */
  label: string;
  tone: "urgent" | "high" | "normal" | "low";
}

const PRIORITY: Record<Severity, PriorityInfo> = {
  P0: { code: "P0", label: "Urgent", tone: "urgent" },
  P1: { code: "P1", label: "High", tone: "high" },
  P2: { code: "P2", label: "Normal", tone: "normal" },
  info: { code: "Info", label: "Low", tone: "low" },
};

export function priority(severity: Severity): PriorityInfo {
  return PRIORITY[severity];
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

/** The web page that shows an item. */
export function itemPath(item: Pick<VectorItem, "id" | "kind">): string {
  const id = encodeURIComponent(item.id);
  if (item.kind === "alert") return `/alerts/${id}`;
  if (item.kind === "update") return `/updates/${id}`;
  return `/items/${id}`;
}
