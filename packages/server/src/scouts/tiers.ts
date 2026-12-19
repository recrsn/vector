import type { Scout, ScoutRun, ScoutRunMemory, ScoutRunTier, ScoutRunTrigger, ScoutSignal, ScoutTriggerKind } from "@vector/shared";

/** The signals a run checks: those on watches in their window, and standing ones. */
export function liveSignals(memory: ScoutRunMemory): ScoutSignal[] {
  return [...memory.watches.filter((w) => w.status === "watching").flatMap((w) => w.signals), ...memory.standing].filter(
    (s) => s.status !== "retired",
  );
}

const WAKES: Record<Exclude<ScoutTriggerKind, "interval">, string> = {
  manual: "Started by hand or by an agent.",
  event: "A Vector item woke it.",
  webhook: "A webhook woke it.",
  escalation: "A checker run escalated.",
};

/**
 * Pick the tier for a run. A checker run only re-reads saved recipes, so
 * anything that needs judgment goes to the analyst: a person or another
 * agent asked, a window closed, or a signal has no recipe yet. The analyst
 * also runs after any run that did not succeed: a checker only escalates on
 * a change, so a lost analyst run would leave a lasting breach unreported.
 */
export function chooseTier(
  scout: Scout,
  trigger: ScoutRunTrigger,
  previousRun: ScoutRun | null,
  memory: ScoutRunMemory,
  now = new Date(),
): { tier: ScoutRunTier; reason: string } {
  const analyst = (reason: string) => ({ tier: "analyst" as const, reason });
  if (!scout.checkerModel) return analyst("The scout has no checker model.");
  if (trigger.kind !== "interval") return analyst(WAKES[trigger.kind]);
  if (previousRun && previousRun.status !== "succeeded") return analyst(`The last run ended ${previousRun.status}.`);
  const closed = memory.watches.find((w) => w.status === "watching" && w.closesAt && Date.parse(w.closesAt) <= now.getTime());
  if (closed) return analyst(`The window of ${closed.key} closed.`);
  const signals = liveSignals(memory);
  if (!signals.length) return analyst("There are no signals to check.");
  const unready = signals.find((s) => s.status === "new" || !s.how);
  if (unready) return analyst(`The signal ${unready.name} has no result or recipe yet.`);
  return { tier: "checker", reason: `${signals.length} signal${signals.length === 1 ? "" : "s"} to check.` };
}

const ALARM = new Set(["breach", "unknown"]);

/** Signals whose status moved to or from breach or unknown between two snapshots. */
export function statusChanges(before: ScoutRunMemory, after: ScoutRunMemory): string[] {
  const all = (m: ScoutRunMemory) => [
    ...m.watches.flatMap((w) => w.signals.map((s) => ({ s, where: `${w.key} ` }))),
    ...m.standing.map((s) => ({ s, where: "" })),
  ];
  const previous = new Map(all(before).map(({ s }) => [s.id, s.status]));
  const changes = new Set<string>();
  for (const { s, where } of all(after)) {
    const was = previous.get(s.id);
    if (!was || was === s.status || s.status === "retired") continue;
    if (ALARM.has(was) || ALARM.has(s.status)) {
      changes.add(`${where}${s.name} went from ${was} to ${s.status}${s.lastValue ? ` (${s.lastValue})` : ""}.`);
    }
  }
  return [...changes];
}

/**
 * When a busy scout gets a second trigger, the one that ranks higher waits
 * for the next run. An escalation must not give way to a routine interval.
 */
const TRIGGER_RANK: Record<ScoutTriggerKind, number> = { interval: 0, event: 1, webhook: 1, manual: 1, escalation: 2 };

export function outranks(next: ScoutRunTrigger, held: ScoutRunTrigger | undefined): boolean {
  return !held || TRIGGER_RANK[next.kind] >= TRIGGER_RANK[held.kind];
}
