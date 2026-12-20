import {
  nextWake,
  triggerAsks,
  type Scout,
  type ScoutRun,
  type ScoutRunMemory,
  type ScoutRunTier,
  type ScoutRunTrigger,
  type ScoutSignal,
  type ScoutTriggerKind,
  type ScoutWake,
  type ScoutWatch,
} from "@vector/shared";

/** The part of a run's memory that tiers look at. */
type WatchMemory = Pick<ScoutRunMemory, "watches" | "standing">;

/** The signals a run checks: those on watches in their window, and standing ones. */
export function liveSignals(memory: WatchMemory): ScoutSignal[] {
  return [...memory.watches.filter((w) => w.status === "watching").flatMap((w) => w.signals), ...memory.standing].filter(
    (s) => s.status !== "retired",
  );
}

/** Open watches whose wake has come: a checkAt or the end of a window that no analyst run has seen. */
export function dueWatches(memory: WatchMemory, now = new Date()): { watch: ScoutWatch; wake: ScoutWake }[] {
  return memory.watches.flatMap((watch) => {
    const wake = nextWake(watch, now);
    return wake?.due ? [{ watch, wake }] : [];
  });
}

/** The memory with only the signals whose recipe needs a model: MCP calls. Vector runs scripts itself. */
export function mcpOnly<M extends WatchMemory>(memory: M): M {
  const keep = (s: ScoutSignal) => s.recipe?.kind === "mcp";
  return {
    ...memory,
    watches: memory.watches.map((w) => ({ ...w, signals: w.signals.filter(keep) })),
    standing: memory.standing.filter(keep),
  };
}

const WAKES: Record<Exclude<ScoutTriggerKind, "interval">, string> = {
  manual: "Started by hand or by an agent.",
  event: "A Vector item woke it.",
  webhook: "A webhook woke it.",
  escalation: "A checker run escalated.",
  scheduled: "A watch's wake is due.",
  feedback: "One of its alerts was closed as a false alarm.",
};

/**
 * Pick the tier for a run. A checker run only re-reads saved recipes, so
 * anything that needs judgment goes to the analyst: a person or another
 * agent asked, a watch's wake is due (its checkAt or the end of its window),
 * or a signal has no recipe yet. The analyst also runs after any run that
 * did not succeed: a checker only escalates on a change, so a lost analyst
 * run would leave a lasting breach unreported.
 */
export function chooseTier(
  scout: Scout,
  trigger: ScoutRunTrigger,
  previousRun: ScoutRun | null,
  memory: WatchMemory,
  now = new Date(),
): { tier: ScoutRunTier; reason: string } {
  const analyst = (reason: string) => ({ tier: "analyst" as const, reason });
  if (!scout.checkerModel) return analyst("The scout has no checker model.");
  if (trigger.kind !== "interval") return analyst(WAKES[trigger.kind]);
  if (previousRun && previousRun.status !== "succeeded") return analyst(`The last run ended ${previousRun.status}.`);
  const [due] = dueWatches(memory, now);
  if (due) return analyst(`A wake of ${due.watch.key} is due: ${due.wake.reason}`);
  const signals = liveSignals(memory);
  if (!signals.length) return analyst("There are no signals to check.");
  const unready = signals.find((s) => !s.recipe);
  if (unready) return analyst(`The signal ${unready.name} has no recipe yet.`);
  const fresh = signals.find((s) => s.status === "new" && s.recipe?.kind !== "script");
  if (fresh) return analyst(`The signal ${fresh.name} has no result yet.`);
  return { tier: "checker", reason: `${signals.length} signal${signals.length === 1 ? "" : "s"} to check.` };
}

const ALARM = new Set(["breach", "unknown"]);

/** Signals whose status moved to or from breach or unknown between two snapshots. */
export function statusChanges(before: WatchMemory, after: WatchMemory): string[] {
  const all = (m: WatchMemory) => [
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
const TRIGGER_RANK: Record<ScoutTriggerKind, number> = { interval: 0, event: 1, webhook: 1, manual: 1, scheduled: 1, feedback: 1, escalation: 2 };

export function outranks(next: ScoutRunTrigger, held: ScoutRunTrigger | undefined): boolean {
  return !held || TRIGGER_RANK[next.kind] >= TRIGGER_RANK[held.kind];
}

/**
 * The trigger to hold for a busy scout's next run. The higher rank wins, but
 * a request someone made (a manual run's reason) is never lost: it rides on
 * the winner. A scheduled trigger never replaces a held request, since any
 * main-model run handles due wakes and a scheduled follow-up is dropped when
 * no wake is due.
 */
export function holdTrigger(next: ScoutRunTrigger, held: ScoutRunTrigger | undefined): ScoutRunTrigger {
  if (!held) return next;
  const keepHeld = !outranks(next, held) || (next.kind === "scheduled" && triggerAsks(held).length > 0);
  const [winner, loser] = keepHeld ? [held, next] : [next, held];
  const has = triggerAsks(winner);
  const carried = triggerAsks(loser).filter((a) => !has.includes(a));
  if (!carried.length) return winner;
  const also = Array.isArray(winner.detail.alsoAsked) ? (winner.detail.alsoAsked as unknown[]) : [];
  return { ...winner, detail: { ...winner.detail, alsoAsked: [...also, ...carried] } };
}
