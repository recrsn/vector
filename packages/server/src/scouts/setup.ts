import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_SCOUT_MODEL,
  ListItemsInputSchema,
  type Scout,
  ScoutInputSchema,
  ScoutPatchSchema,
  type ScoutSetupContext,
  type ScoutThread,
} from "@vector/shared";
import type { SetupHost, SetupStreamEvent, SetupTurnOutcome, SetupTurnParams } from "@vector/scouts";
import { describeSetupContext, gatherSetupContext } from "./context.ts";
import { scoutTimeline } from "./timeline.ts";
import { VectorError, type VectorStore } from "../store.ts";
import type { ScoutManager } from "./manager.ts";
import type { ScoutStore } from "./store.ts";
import { createWatchHost } from "./watch-host.ts";
import type { ScoutThreadStore } from "./threads.ts";

/** Runs one setup turn. Production passes `runSetupTurn` from @vector/scouts. */
export type SetupRunner = (params: Omit<SetupTurnParams, "query">) => Promise<SetupTurnOutcome>;

export type ThreadChange =
  | { type: "thread.changed"; threadId: string; scoutId: string | null }
  /** Live progress of a turn. Not stored; the finished message is. */
  | { type: "thread.stream"; threadId: string; event: SetupStreamEvent };

export interface SetupManagerOptions {
  resolveClaude: () => string | null;
  /** Each thread works in `<workDir>/_setup/<threadId>`. */
  workDir: string;
  /** Finds what a scout could watch. Defaults to looking at this machine. */
  gatherContext?: () => Promise<ScoutSetupContext>;
}

const FINISHED = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
/** Log entries per peek_run call. */
const PEEK_ENTRIES = 40;

/**
 * Runs the authoring agent for setup threads: one turn at a time per
 * thread, outside the scout run queue so a person never waits on it.
 */
export class SetupManager {
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly listeners = new Set<(change: ThreadChange) => void>();
  private closed = false;
  private contextCache: { at: number; value: Promise<ScoutSetupContext> } | null = null;

  constructor(
    private readonly store: VectorStore,
    private readonly scouts: ScoutStore,
    private readonly threads: ScoutThreadStore,
    private readonly manager: ScoutManager,
    private readonly runner: SetupRunner,
    private readonly options: SetupManagerOptions,
  ) {}

  async start(): Promise<void> {
    await this.threads.interruptRunning();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const turn of this.active.values()) turn.controller.abort("Vector is shutting down.");
    await Promise.allSettled([...this.active.values()].map((t) => t.done));
  }

  onChange(listener: (change: ThreadChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async emit(threadId: string): Promise<void> {
    const thread = await this.threads.getThread(threadId);
    for (const listener of this.listeners) listener({ type: "thread.changed", threadId, scoutId: thread.scoutId });
  }

  /** What a scout could watch on this machine. Cached for a minute. */
  context(): Promise<ScoutSetupContext> {
    if (!this.contextCache || Date.now() - this.contextCache.at > 60_000) {
      this.contextCache = { at: Date.now(), value: (this.options.gatherContext ?? (() => gatherSetupContext(this.store)))() };
    }
    return this.contextCache.value;
  }

  /** Add the person's message and start a turn. Throws 409 while a turn runs. */
  async send(threadId: string, message: string): Promise<ScoutThread> {
    if (this.closed) throw new VectorError("Vector is shutting down", "SHUTTING_DOWN", 503);
    // Check and reserve with no await between them.
    if (this.active.has(threadId)) throw new VectorError("The agent is still working on this thread", "THREAD_BUSY", 409);
    const controller = new AbortController();
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.active.set(threadId, { controller, done });
    try {
      await this.threads.getThread(threadId);
      await this.threads.appendMessage(threadId, "person", message);
      await this.threads.setStatus(threadId, "running");
    } catch (err) {
      this.active.delete(threadId);
      release();
      throw err;
    }
    void this.turn(threadId, message, controller).finally(() => {
      this.active.delete(threadId);
      release();
    });
    await this.emit(threadId);
    return this.threads.getThread(threadId);
  }

  cancel(threadId: string): boolean {
    const turn = this.active.get(threadId);
    if (!turn) return false;
    turn.controller.abort("Stopped by the person.");
    return true;
  }

  /** Resolves when no turn is running. Tests use it. */
  async idle(): Promise<void> {
    while (this.active.size) await Promise.allSettled([...this.active.values()].map((t) => t.done));
  }

  private async turn(threadId: string, message: string, controller: AbortController): Promise<void> {
    try {
      const claudePath = this.options.resolveClaude();
      if (!claudePath) throw new Error("claude is not on Vector's PATH. Install Claude Code and restart Vector.");
      const resume = await this.threads.sessionStarted(threadId);
      const scout = await this.scoutOf(threadId);
      const cwd = join(this.options.workDir, "_setup", threadId);
      mkdirSync(cwd, { recursive: true });
      const outcome = await this.runner({
        threadId,
        resume,
        message,
        host: this.createHost(threadId),
        claudePath,
        cwd,
        model: scout?.model ?? DEFAULT_SCOUT_MODEL,
        scoutName: scout?.name ?? null,
        context: resume ? null : describeSetupContext(await this.context()),
        signal: controller.signal,
      });
      // The session exists once a turn ran, even a failed one; resume it next.
      await this.threads.markSessionStarted(threadId);
      if (outcome.costUsd) await this.threads.addCost(threadId, outcome.costUsd);
      if (outcome.error) await this.threads.appendMessage(threadId, "error", outcome.error);
    } catch (err) {
      await this.threads.appendMessage(threadId, "error", err instanceof Error ? err.message : String(err));
    } finally {
      await this.threads.setStatus(threadId, "idle");
      await this.emit(threadId);
    }
  }

  private async scoutOf(threadId: string): Promise<Scout | null> {
    const thread = await this.threads.getThread(threadId);
    return thread.scoutId ? this.scouts.findScout(thread.scoutId) : null;
  }

  private createHost(threadId: string): SetupHost {
    const { store, scouts, threads, manager } = this;
    const need = async () => {
      const scout = await this.scoutOf(threadId);
      if (!scout) throw new Error("The scout does not exist yet. Call save_scout first.");
      return scout;
    };
    return {
      ...createWatchHost(scouts.watches, async () => (await need()).id, { kind: "setup" }, (scoutId) => manager.afterConfigChange(scoutId), manager.scriptTester()),
      getScout: () => this.scoutOf(threadId),
      saveScout: async (input) => {
        const existing = await this.scoutOf(threadId);
        let saved: Scout;
        if (!existing) {
          saved = await scouts.createScout(ScoutInputSchema.parse(input));
          await threads.linkScout(threadId, saved.id);
        } else {
          const { name, ...patch } = input;
          if (name !== undefined && name !== existing.name) throw new Error(`The name is ${existing.name} and cannot change.`);
          saved = await scouts.updateScout(existing.id, ScoutPatchSchema.parse(patch));
        }
        await manager.afterConfigChange(saved.id);
        await this.emit(threadId);
        return scouts.getScout(saved.id);
      },
      writeNotebook: async (bodyMd, note) => {
        const scout = await need();
        const revision = await scouts.writeNotebook(scout.id, bodyMd, { note: note ?? "Set up by the authoring agent" });
        await manager.afterConfigChange(scout.id);
        return { revision };
      },
      setState: async (state) => {
        const scout = await need();
        await scouts.setState(scout.id, state);
        await manager.afterConfigChange(scout.id);
      },
      startRun: async (reason) => {
        const scout = await need();
        const res = await manager.dispatch(scout.id, { kind: "manual", detail: { by: "setup", threadId, ...(reason ? { reason } : {}) } });
        if (res.run) {
          await threads.appendMessage(threadId, "run", reason ?? "Test run", { runId: res.run.id, ...(reason ? { reason } : {}) });
          await this.emit(threadId);
          return { runId: res.run.id, status: res.run.status };
        }
        if (res.coalesced) {
          return {
            runId: null,
            liveRunId: res.liveRunId ?? null,
            note: "A run is going. Your request rides on the next run, which starts when it ends. Watch the current run with peek_run; then call peek_run without runId to follow the next one.",
          };
        }
        return { runId: null, note: res.skipped ?? "The run did not start." };
      },
      getRun: async (runId, waitSeconds) => {
        const scout = await need();
        const deadline = Date.now() + waitSeconds * 1000;
        let run = await scouts.getRunDetail(runId);
        if (run.scoutId !== scout.id) throw new Error(`Run ${runId} is not this scout's.`);
        while (!FINISHED.has(run.status) && Date.now() < deadline) {
          await Bun.sleep(1000);
          run = await scouts.getRunDetail(runId);
        }
        const { log, ...rest } = run;
        return { ...rest, finished: FINISHED.has(run.status), logTail: log.slice(-30) };
      },
      peekRun: async (runId, after) => {
        const scout = await need();
        let id = runId;
        if (!id) {
          const runs = await scouts.listRuns(scout.id, 5);
          id = (runs.find((r) => r.status === "running") ?? runs.find((r) => r.status === "queued") ?? runs[0])?.id ?? null;
          if (!id) return { run: null, note: "The scout has not run yet." };
        }
        const run = await scouts.getRunDetail(id);
        if (run.scoutId !== scout.id) throw new Error(`Run ${id} is not this scout's.`);
        const { log, ...rest } = run;
        const from = after === null ? Math.max(0, log.length - PEEK_ENTRIES) : Math.min(after, log.length);
        const entries = log.slice(from, from + PEEK_ENTRIES).map((e) => ({ ...e, text: e.text.length > 500 ? `${e.text.slice(0, 500)}…` : e.text }));
        const finished = FINISHED.has(run.status);
        return {
          runId: rest.id,
          status: rest.status,
          tier: rest.tier,
          model: rest.model,
          trigger: rest.trigger,
          startedAt: rest.startedAt,
          finishedAt: rest.finishedAt,
          finished,
          ...(finished ? { resultText: rest.resultText, error: rest.error, outputs: rest.outputs } : {}),
          entries,
          next: from + entries.length,
          more: from + entries.length < log.length,
        };
      },
      listItems: async (input) => ({ items: await store.listItems(ListItemsInputSchema.parse(input)) }),
      getItem: async (itemId) => {
        const item = await store.getItem({ itemId });
        if (!item) throw new Error(`Item not found: ${itemId}`);
        return item;
      },
      timeline: async (limit) => {
        const scout = await need();
        const clip = (text: string | null, max = 600) => (text && text.length > max ? `${text.slice(0, max)}…` : text);
        const events = (await scoutTimeline(store, scouts, scout, limit)).map((e) => {
          switch (e.type) {
            case "run":
              return {
                at: e.at,
                type: "run",
                runId: e.run.id,
                trigger: e.run.trigger.kind,
                status: e.run.status,
                costUsd: e.run.costUsd,
                summary: clip(e.run.resultText),
                error: clip(e.run.error),
                itemIds: e.run.outputs.itemIds,
              };
            case "notebook":
              return { at: e.at, type: "notebook", revision: e.revision, by: e.runId ? `run ${e.runId}` : "a person or the setup agent", note: e.note };
            case "alert":
              return {
                at: e.at,
                type: "alert",
                itemId: e.item.id,
                title: e.entry.title ?? e.item.title,
                summary: e.entry.summary,
                severity: e.entry.severity,
                state: e.entry.state,
                status: e.entry.status,
                by: e.entry.actor,
                reason: e.entry.reason,
                note: e.entry.note,
                repeats: e.entry.repeats,
              };
            case "event":
              return { at: e.at, type: "event", kind: e.event.kind, title: e.event.title, bodyMd: e.event.bodyMd, runId: e.event.runId };
            default:
              return { at: e.at, type: e.type, itemId: e.item.id, title: e.item.title, summary: e.item.summary, status: e.item.status };
          }
        });
        return { state: scout.state, events };
      },
      ask: async (question, options, multiSelect) => {
        await threads.appendMessage(threadId, "question", question, { options, multiSelect });
        await this.emit(threadId);
      },
      stream: (event) => {
        for (const listener of this.listeners) listener({ type: "thread.stream", threadId, event });
      },
      message: async (role, text) => {
        await threads.appendMessage(threadId, role, text);
        await this.emit(threadId);
      },
    };
  }
}
