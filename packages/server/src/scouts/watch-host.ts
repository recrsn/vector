import {
  ScoutCheckInputSchema,
  ScoutCloseWatchInputSchema,
  ScoutMemoryInputSchema,
  type ScoutRequester,
  ScoutSignalInputSchema,
  ScoutWatchInputSchema,
} from "@vector/shared";
import type { WatchHost } from "@vector/scouts";
import { z } from "zod";
import type { WatchStore } from "./watches.ts";

const ListSchema = z.object({ open: z.boolean().optional() });
const RefSchema = z.object({ watch: z.string().min(1) });
const AddSignalSchema = ScoutSignalInputSchema.extend({ watch: z.string().min(1).optional() });
const RetireSchema = z.object({ signalId: z.string().min(1), note: z.string().min(1).max(4000) });
const RecallSchema = z.object({ query: z.string().max(200).optional(), scope: z.string().max(240).optional() });
const ChecksSchema = z.object({ checks: z.array(ScoutCheckInputSchema).min(1) });

/**
 * The Vector side of the watch tools, bound to one scout. `scoutId` throws
 * when there is no scout yet; `changed` tells the web app to reload.
 */
export function createWatchHost(
  watches: WatchStore,
  scoutId: () => Promise<string>,
  by: ScoutRequester,
  changed: (scoutId: string) => Promise<void> | void,
): WatchHost {
  const write = async <T>(fn: (id: string) => Promise<T>): Promise<T> => {
    const id = await scoutId();
    const result = await fn(id);
    await changed(id);
    return result;
  };
  return {
    listWatches: async (input) => ({ watches: await watches.listWatches(await scoutId(), ListSchema.parse(input)) }),
    getWatch: async (input) => watches.getWatch(await scoutId(), RefSchema.parse(input).watch, 10),
    openWatch: (input) => write((id) => watches.openWatch(id, ScoutWatchInputSchema.parse(input), by)),
    addSignal: (input) =>
      write((id) => {
        const { watch, ...signal } = AddSignalSchema.parse(input);
        return watches.upsertSignal(id, watch ?? null, signal, by);
      }),
    retireSignal: (input) =>
      write((id) => {
        const { signalId, note } = RetireSchema.parse(input);
        return watches.retireSignal(id, signalId, note);
      }),
    closeWatch: (input) => write((id) => watches.closeWatch(id, ScoutCloseWatchInputSchema.parse(input))),
    remember: (input) => write((id) => watches.remember(id, ScoutMemoryInputSchema.parse(input), by)),
    forget: (key) => write(async (id) => ({ forgotten: await watches.forget(id, z.string().min(1).parse(key)) })),
    recall: async (input) => ({ memories: await watches.listMemories(await scoutId(), RecallSchema.parse(input)) }),
  };
}

/** Saving check results, for runs only. */
export function createCheckHost(
  watches: WatchStore,
  scoutId: string,
  runId: string,
  changed: (scoutId: string) => Promise<void> | void,
) {
  return {
    async recordChecks(input: Record<string, unknown>) {
      const signals = await watches.recordChecks(scoutId, runId, ChecksSchema.parse(input).checks);
      await changed(scoutId);
      return { saved: signals.length, signals: signals.map((s) => ({ id: s.id, key: s.key, status: s.status, lastValue: s.lastValue })) };
    },
  };
}
