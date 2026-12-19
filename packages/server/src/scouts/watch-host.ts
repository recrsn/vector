import {
  ScoutCheckInputSchema,
  ScoutCloseWatchInputSchema,
  ScoutMemoryInputSchema,
  type ScoutRequester,
  type ScoutRecipe,
  type ScoutSignalInput,
  ScoutSignalInputSchema,
  ScoutWatchInputSchema,
  type ScriptResult,
  signalKey,
} from "@vector/shared";
import type { WatchHost } from "@vector/scouts";
import { z } from "zod";
import { lineFor, type ScriptRun } from "./recipes.ts";
import type { WatchStore } from "./watches.ts";

/** Runs a script recipe once in the scout's working directory. */
export type ScriptTester = (scoutId: string, recipe: Extract<ScoutRecipe, { kind: "script" }>) => Promise<ScriptRun>;

/**
 * Run each script recipe once before it is saved, so only scripts that
 * print a result line are kept. Returns each signal's line by key.
 */
async function testScripts(scoutId: string, signals: ScoutSignalInput[], tester?: ScriptTester): Promise<Record<string, ScriptResult>> {
  const tested: Record<string, ScriptResult> = {};
  if (!tester) return tested;
  for (const signal of signals) {
    if (signal.recipe?.kind !== "script") continue;
    const key = signal.key ?? signalKey(signal.name);
    const run = await tester(scoutId, signal.recipe);
    if (run.error) throw new Error(`Nothing was saved. Vector ran ${run.command} for ${key} and got no result: ${run.error}`);
    const line = lineFor(run, key);
    if (!line) {
      throw new Error(
        `Nothing was saved. ${run.command} printed ${run.lines.length} lines but none with key ${key}. Print {"key":"${key}","status":"ok","value":"...","number":1} or a single line without a key.`,
      );
    }
    tested[key] = line;
  }
  return tested;
}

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
  testScript?: ScriptTester,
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
    openWatch: (input) =>
      write(async (id) => {
        const parsed = ScoutWatchInputSchema.parse(input);
        const tested = await testScripts(id, parsed.signals ?? [], testScript);
        const result = await watches.openWatch(id, parsed, by);
        return Object.keys(tested).length ? { ...result, scriptResults: tested } : result;
      }),
    addSignal: (input) =>
      write(async (id) => {
        const { watch, ...signal } = AddSignalSchema.parse(input);
        const tested = await testScripts(id, [signal], testScript);
        const result = await watches.upsertSignal(id, watch ?? null, signal, by);
        const line = Object.values(tested)[0];
        return line ? { ...result, scriptResult: line, note: "Vector ran the script once; the result is not saved as a check." } : result;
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
