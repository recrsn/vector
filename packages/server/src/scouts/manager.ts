import { mkdirSync } from "node:fs";
import {
  ListItemsInputSchema,
  RecordAlertInputSchema,
  RecordDecisionInputSchema,
  RecordUpdateInputSchema,
  type Scout,
  type ScoutLogEntry,
  ScoutNotifyInputSchema,
  type ScoutRun,
  type ScoutClosedAlert,
  type ScoutOpenAlert,
  type ScoutRunMemory,
  NOTEBOOK_MAX_CHARS,
  ScoutEventInputSchema,
  type ScoutRunOutputs,
  type ScoutRunTrigger,
  type ScoutTrigger,
  scoutSource,
  type VectorItem,
  WaitForDecisionInputSchema,
} from "@vector/shared";
import { editOnce, type RunScoutParams, type ScoutHost, type ScoutRunOutcome } from "@vector/scouts";
import { type StoreChangeEvent, VectorError, type VectorStore } from "../store.ts";
import { signWebhookPayload } from "../webhook.ts";
import type { ScoutStore } from "./store.ts";
import { checkScriptSignals, runScript, scoutWorkDir } from "./recipes.ts";
import { chooseTier, dueWatches, holdTrigger, liveSignals, mcpOnly, statusChanges } from "./tiers.ts";
import { createCheckHost, createWatchHost, type ScriptTester } from "./watch-host.ts";

/** Runs one scout turn. Production passes `runScout` from @vector/scouts. */
export type ScoutRunner = (params: Omit<RunScoutParams, "query">) => Promise<ScoutRunOutcome>;

export interface ScoutManagerOptions {
  /** Finds the `claude` executable. Returns null when it is not on PATH. */
  resolveClaude: () => string | null;
  /** Parent of each scout's default working directory. */
  workDir: string;
  maxConcurrent?: number;
  /** How often to check interval triggers. */
  tickMs?: number;
}

export interface ScoutChange {
  type: "scout.changed" | "scout.deleted";
  scoutId: string;
  runId?: string;
}

const LOG_FLUSH_MS = 1500;
/** How many closed alerts a run sees. */
const CLOSED_ALERTS_SHOWN = 10;

/** A dedupe key as the scout gave it, without the scout's source prefix. */
function ownKey(source: string, key: string | null): string | null {
  return key?.startsWith(`${source}:`) ? key.slice(source.length + 1) : key;
}

function nowIso(): string {
  return new Date().toISOString();
}

function intervalMinutes(scout: Scout): number | null {
  const minutes = scout.triggers
    .filter((t): t is Extract<ScoutTrigger, { kind: "interval" }> => t.kind === "interval")
    .map((t) => t.everyMinutes);
  return minutes.length ? Math.min(...minutes) : null;
}

const CHANGE_NAMES: Record<StoreChangeEvent["type"], "created" | "updated" | "resolved"> = {
  "item.created": "created",
  "item.updated": "updated",
  "item.resolved": "resolved",
};

/** True when the change matches every filter the trigger sets. */
export function eventMatches(
  trigger: Extract<ScoutTrigger, { kind: "event" }>,
  change: StoreChangeEvent,
): boolean {
  const item = change.item;
  if (!trigger.changes.includes(CHANGE_NAMES[change.type])) return false;
  if (trigger.itemKinds?.length && !trigger.itemKinds.includes(item.kind)) return false;
  if (trigger.sources?.length && !trigger.sources.includes(item.source ?? "")) return false;
  if (trigger.categories?.length && !trigger.categories.includes(item.category)) return false;
  if (trigger.severities?.length && !trigger.severities.includes(item.severity)) return false;
  return true;
}

interface ActiveRun {
  runId: string;
  scoutId: string;
  controller: AbortController;
}

/**
 * Starts scout runs from triggers, one run per scout at a time. A trigger
 * that fires while its scout is queued or running is folded into one
 * follow-up run.
 */
export class ScoutManager {
  private readonly queue: { scoutId: string; runId: string }[] = [];
  private readonly active = new Map<string, ActiveRun>();
  /** One follow-up trigger per busy scout; the newest wins. */
  private readonly pending = new Map<string, ScoutRunTrigger>();
  /** Scouts whose run is being created; they count as busy. */
  private readonly reserved = new Set<string>();
  private readonly lastEventRun = new Map<string, number>();
  private readonly listeners = new Set<(change: ScoutChange) => void>();
  private readonly running = new Set<Promise<void>>();
  private unsubscribeStore: (() => void) | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(
    private readonly store: VectorStore,
    private readonly scouts: ScoutStore,
    private readonly runner: ScoutRunner,
    private readonly options: ScoutManagerOptions,
  ) {}

  /** Recover from a restart, then start listening for triggers. */
  async start(): Promise<void> {
    await this.scouts.interruptActiveRuns();
    for (const scout of await this.scouts.listScouts()) await this.reschedule(scout);
    this.unsubscribeStore = this.store.onChange((change) => {
      void this.handleItemChange(change).catch((err) => console.error("scout event trigger failed:", err));
    });
    this.ticker = setInterval(() => void this.tick().catch((err) => console.error("scout tick failed:", err)), this.options.tickMs ?? 15_000);
  }

  /** Stop triggers and cancel running scouts. Waits for runs to record their end. */
  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribeStore?.();
    if (this.ticker) clearInterval(this.ticker);
    for (const run of this.active.values()) run.controller.abort("Vector is shutting down.");
    await Promise.allSettled([...this.running]);
  }

  onChange(listener: (change: ScoutChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: ScoutChange): void {
    for (const listener of this.listeners) listener(change);
  }

  /** Set or clear the next interval run after a config change. */
  async reschedule(scout: Scout): Promise<void> {
    const minutes = scout.enabled ? intervalMinutes(scout) : null;
    if (minutes === null) {
      if (scout.nextRunAt) await this.scouts.setNextRunAt(scout.id, null);
      return;
    }
    const due = new Date(Date.now() + minutes * 60_000);
    // Keep an earlier due time, so a config edit does not push the run back.
    if (scout.nextRunAt && new Date(scout.nextRunAt) <= due) return;
    await this.scouts.setNextRunAt(scout.id, due.toISOString());
  }

  async afterConfigChange(scoutId: string): Promise<void> {
    const scout = await this.scouts.getScout(scoutId);
    await this.reschedule(scout);
    this.emit({ type: "scout.changed", scoutId });
  }

  notifyDeleted(scoutId: string): void {
    for (const run of this.active.values()) {
      if (run.scoutId === scoutId) run.controller.abort("The scout was deleted.");
    }
    this.pending.delete(scoutId);
    this.emit({ type: "scout.deleted", scoutId });
  }

  /**
   * Start a run, or fold the trigger into a follow-up when the scout is busy.
   * Only manual runs start a scout that is off.
   */
  async dispatch(
    scoutId: string,
    trigger: ScoutRunTrigger,
  ): Promise<{ run: ScoutRun | null; coalesced: boolean; skipped?: string; liveRunId?: string }> {
    if (this.closed) return { run: null, coalesced: false, skipped: "Vector is shutting down." };
    const scout = await this.scouts.getScout(scoutId);
    if (!scout.enabled && trigger.kind !== "manual") {
      return { run: null, coalesced: false, skipped: "The scout is off." };
    }
    // A wake held as a follow-up may have been handled by the run before it.
    if (trigger.kind === "scheduled" && !(await this.scouts.watches.dueWakes(scout.id)).length) {
      return { run: null, coalesced: false, skipped: "No wake is due." };
    }
    // The check and the reservation run without an await between them, so
    // two dispatches at once cannot both start a run.
    const busy =
      this.reserved.has(scout.id) ||
      [...this.active.values()].some((r) => r.scoutId === scout.id) ||
      this.queue.some((q) => q.scoutId === scout.id);
    if (busy) {
      this.pending.set(scout.id, holdTrigger(trigger, this.pending.get(scout.id)));
      const live = [...this.active.values()].find((r) => r.scoutId === scout.id) ?? this.queue.find((q) => q.scoutId === scout.id);
      return { run: null, coalesced: true, ...(live ? { liveRunId: live.runId } : {}) };
    }
    this.reserved.add(scout.id);
    let run: ScoutRun;
    try {
      run = await this.scouts.createRun(scout.id, trigger);
      this.queue.push({ scoutId: scout.id, runId: run.id });
    } finally {
      this.reserved.delete(scout.id);
    }
    this.emit({ type: "scout.changed", scoutId: scout.id, runId: run.id });
    this.pump();
    return { run, coalesced: false };
  }

  cancel(runId: string): boolean {
    const active = [...this.active.values()].find((r) => r.runId === runId);
    if (active) {
      active.controller.abort("Cancelled by the person.");
      return true;
    }
    const queued = this.queue.findIndex((q) => q.runId === runId);
    if (queued !== -1) {
      const [entry] = this.queue.splice(queued, 1);
      void this.scouts
        .updateRun(runId, { status: "cancelled", finishedAt: nowIso(), error: "Cancelled before it started." })
        .then(() => this.emit({ type: "scout.changed", scoutId: entry!.scoutId, runId }));
      return true;
    }
    return false;
  }

  /** Resolves when no run is queued or running. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.queue.length || this.running.size) {
      await Promise.allSettled([...this.running]);
      await Promise.resolve();
    }
  }

  private pump(): void {
    const max = this.options.maxConcurrent ?? Number.POSITIVE_INFINITY;
    while (!this.closed && this.active.size < max && this.queue.length) {
      const next = this.queue.shift()!;
      const controller = new AbortController();
      this.active.set(next.runId, { ...next, controller });
      const task = this.execute(next.scoutId, next.runId, controller).finally(() => {
        this.active.delete(next.runId);
        const follow = this.pending.get(next.scoutId);
        if (follow && !this.closed) {
          this.pending.delete(next.scoutId);
          // Tracked as running work until it is queued, so idle() waits for it.
          const queued: Promise<void> = this.dispatch(next.scoutId, follow)
            .then(() => undefined)
            .catch((err) => console.error("scout follow-up failed:", err))
            .finally(() => this.running.delete(queued));
          this.running.add(queued);
        }
        this.running.delete(task);
        this.pump();
      });
      this.running.add(task);
    }
  }

  /** Run one queued run. Any error ends the run as failed, never as stuck. */
  private async execute(scoutId: string, runId: string, controller: AbortController): Promise<void> {
    try {
      await this.executeRun(scoutId, runId, controller);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(`scout run ${runId} failed:`, err);
      if (!(await this.scouts.findScout(scoutId).catch(() => null))) return;
      await this.scouts
        .updateRun(runId, { status: "failed", finishedAt: nowIso(), error })
        .catch((e) => console.error("could not record the failed run:", e));
      // Wakes that are due wait WAKE_RETRY_MINUTES, so a run that keeps throwing does not restart on every tick.
      await this.scouts.watches
        .dueWakes(scoutId)
        .then((due) => this.scouts.watches.retryWakes(scoutId, due.map((d) => d.watch.id), nowIso()))
        .catch((e) => console.error("could not defer the wakes:", e));
      this.emit({ type: "scout.changed", scoutId, runId });
    }
  }

  private async executeRun(scoutId: string, runId: string, controller: AbortController): Promise<void> {
    const scout = await this.scouts.findScout(scoutId);
    if (!scout) return;
    const run = await this.scouts.getRun(runId);
    const log: ScoutLogEntry[] = [];
    const outputs: ScoutRunOutputs = { itemIds: [], webhooksSent: 0, notebookRevisions: [] };
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = async () => {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      await this.scouts.updateRun(runId, { log, outputs });
      this.emit({ type: "scout.changed", scoutId, runId });
    };
    const escalations: string[] = [];
    const host = this.createHost(scout, runId, outputs, escalations, (entry) => {
      log.push({ at: nowIso(), ...entry });
      flushTimer ??= setTimeout(() => void flush(), LOG_FLUSH_MS);
    });
    // The snapshot before scripts run is what escalation compares against.
    const before: ScoutRunMemory = {
      ...(await this.scouts.watches.runMemory(scoutId)),
      alerts: await this.openAlerts(scout),
      closedAlerts: await this.closedAlerts(scout),
    };
    const previousRun = await this.scouts.previousRun(scoutId, runId);
    const startedAt = nowIso();
    const { tier, reason: why } = chooseTier(scout, run.trigger, previousRun, before, new Date(startedAt));
    // An analyst carries on from its own last run; checker runs in between only save checks.
    const handover = tier === "analyst" ? await this.scouts.previousRun(scoutId, runId, "analyst") : previousRun;
    // An analyst run handles the wakes that are due when it starts.
    const woken = tier === "analyst" ? dueWatches(before, new Date(startedAt)).map((d) => d.watch.id) : [];
    let model: string | null = tier === "checker" && scout.checkerModel ? scout.checkerModel : scout.model;
    log.push({ at: nowIso(), type: "system", text: `${tier === "checker" ? "Checker" : "Analyst"} run on ${model}. ${why}` });

    await this.scouts.updateRun(runId, { status: "running", startedAt, tier, model });
    this.emit({ type: "scout.changed", scoutId, runId });

    const cwd = scoutWorkDir(this.options.workDir, scout);
    mkdirSync(cwd, { recursive: true });
    // Vector runs script recipes itself, before any model, on every run.
    const scripted = await checkScriptSignals(cwd, liveSignals(before), this.scriptEnv(scout), controller.signal);
    if (scripted.checks.length) {
      await this.scouts.watches.recordChecks(scoutId, runId, scripted.checks);
      log.push({ at: nowIso(), type: "system", text: `Vector ran the script recipes:\n${scripted.lines.join("\n")}` });
      this.emit({ type: "scout.changed", scoutId, runId });
    }
    const after: ScoutRunMemory = scripted.checks.length ? { ...(await this.scouts.watches.runMemory(scoutId)), alerts: before.alerts, closedAlerts: before.closedAlerts } : before;
    // A checker run only needs a model for MCP recipes.
    const memory = tier === "checker" ? mcpOnly(after) : after;
    const needsModel = tier === "analyst" || liveSignals(memory).length > 0;
    if (!needsModel) model = null;

    const timeout =
      scout.timeoutMinutes != null
        ? setTimeout(
            () => controller.abort(`Timed out after ${scout.timeoutMinutes} minutes.`),
            scout.timeoutMinutes * 60_000,
          )
        : null;
    let outcome: ScoutRunOutcome;
    const claudePath = this.options.resolveClaude();
    if (!needsModel) {
      outcome = {
        status: controller.signal.aborted ? "cancelled" : "succeeded",
        numTurns: 0,
        costUsd: null,
        resultText: scripted.lines.length ? `Vector ran ${scripted.lines.length} script checks; no model was needed.\n${scripted.lines.join("\n")}` : "Nothing to check.",
        error: controller.signal.aborted ? String(controller.signal.reason ?? "Cancelled") : null,
      };
    } else if (!claudePath) {
      outcome = {
        status: "failed",
        numTurns: null,
        costUsd: null,
        resultText: null,
        error: "The claude executable is not on PATH. Install Claude Code and restart Vector with claude on its PATH.",
      };
    } else {
      try {
        outcome = await this.runner({
          scout,
          run,
          previousRun: handover,
          tier,
          memory,
          host,
          claudePath,
          cwd,
          signal: controller.signal,
        });
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }
    if (timeout) clearTimeout(timeout);
    // A timeout aborts the run; report it as a failure, not a cancel.
    const reason = controller.signal.reason;
    if (outcome.status === "cancelled" && typeof reason === "string" && reason.startsWith("Timed out")) {
      outcome = { ...outcome, status: "failed", error: reason };
    }
    if (outcome.error) log.push({ at: nowIso(), type: "error", text: outcome.error });

    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    // The scout may be gone (deleted mid-run); its runs went with it.
    if (!(await this.scouts.findScout(scoutId))) return;
    await this.scouts.updateRun(runId, {
      status: outcome.status,
      ...(model === null ? { model: null } : {}),
      finishedAt: nowIso(),
      numTurns: outcome.numTurns,
      costUsd: outcome.costUsd,
      resultText: outcome.resultText,
      error: outcome.error,
      outputs,
      log,
    });
    if (outcome.status === "succeeded") await this.scouts.watches.markWakesHandled(scoutId, woken, startedAt);
    else await this.scouts.watches.retryWakes(scoutId, woken, startedAt);
    this.emit({ type: "scout.changed", scoutId, runId });
    if (tier === "checker" && outcome.status !== "cancelled") {
      // The run is recorded; a failed escalation must not mark it failed.
      await this.escalate(scoutId, runId, outcome, before, [...scripted.escalations, ...escalations]).catch((err) => console.error(`escalation after ${runId} failed:`, err));
    }
  }

  /** What a script recipe gets in its environment: the scout's name and JSON state, for cursors. */
  private scriptEnv(scout: Scout): Record<string, string> {
    return { SCOUT_NAME: scout.name, SCOUT_STATE: JSON.stringify(scout.state ?? {}) };
  }

  /** Runs a script recipe once in its scout's working directory, before the signal is saved. */
  scriptTester(): ScriptTester {
    return async (scoutId, recipe) => {
      const scout = await this.scouts.getScout(scoutId);
      const cwd = scoutWorkDir(this.options.workDir, scout);
      mkdirSync(cwd, { recursive: true });
      return runScript(cwd, recipe, this.scriptEnv(scout));
    };
  }

  /** The scout's firing and acknowledged alerts, with the keys it gave them. */
  private async openAlerts(scout: Scout): Promise<ScoutOpenAlert[]> {
    const source = scoutSource(scout.name);
    const lists = await Promise.all(
      (["firing", "acknowledged"] as const).map((status) => this.store.listItems({ kind: "alert", status, source, limit: 50 })),
    );
    return lists.flat().map((item) => ({
      itemId: item.id,
      dedupeKey: ownKey(source, item.dedupeKey),
      title: item.title,
      summary: item.summary,
      severity: item.severity,
      status: item.status,
      updatedAt: item.updatedAt,
    }));
  }

  /** The scout's alerts that people or agents closed lately, with the keys it gave them. */
  private async closedAlerts(scout: Scout): Promise<ScoutClosedAlert[]> {
    const source = scoutSource(scout.name);
    const closed = await this.store.closedAlerts(source, CLOSED_ALERTS_SHOWN);
    return closed.map((a) => ({ ...a, dedupeKey: ownKey(source, a.dedupeKey) }));
  }

  /**
   * Start an analyst run after a checker run that asked for one, saw a
   * signal change to or from breach or unknown, or failed. The analyst run
   * waits as the scout's follow-up, since this run still counts as active.
   */
  private async escalate(
    scoutId: string,
    runId: string,
    outcome: ScoutRunOutcome,
    before: ScoutRunMemory,
    asked: string[],
  ): Promise<void> {
    const reasons = [...asked, ...statusChanges(before, await this.scouts.watches.runMemory(scoutId))];
    if (outcome.status === "failed") reasons.push(`The checker run failed: ${outcome.error ?? "no error given"}`);
    if (!reasons.length) return;
    await this.dispatch(scoutId, { kind: "escalation", detail: { escalatedFrom: runId, reasons } });
  }

  /** The Vector side of a run: every write is tagged with the scout and run. */
  private createHost(
    scout: Scout,
    runId: string,
    outputs: ScoutRunOutputs,
    escalations: string[],
    log: ScoutHost["log"],
  ): ScoutHost {
    const source = scoutSource(scout.name);
    const tag = (input: Record<string, unknown>) => {
      const dedupeKey = typeof input.dedupeKey === "string" ? input.dedupeKey : undefined;
      return {
        ...input,
        source,
        category: input.category ?? "scout",
        // Keys are per scout, so two scouts cannot collide.
        ...(dedupeKey ? { dedupeKey: dedupeKey.startsWith(`${source}:`) ? dedupeKey : `${source}:${dedupeKey}` } : {}),
        metadata: { ...(input.metadata as Record<string, unknown> | undefined), scout: scout.name, scoutRunId: runId },
      };
    };
    const recorded = (item: VectorItem) => {
      if (!outputs.itemIds.includes(item.id)) outputs.itemIds.push(item.id);
    };
    const scouts = this.scouts;
    const store = this.store;
    const changed = (scoutId: string) => this.emit({ type: "scout.changed", scoutId, runId });

    return {
      ...createWatchHost(scouts.watches, async () => scout.id, { kind: "run", runId }, changed, this.scriptTester()),
      ...createCheckHost(scouts.watches, scout.id, runId, changed),
      async escalate(reasons) {
        escalations.push(...reasons);
        return { escalated: true, note: "Vector starts an analyst run when you finish." };
      },
      async readNotebook() {
        const current = await scouts.getScout(scout.id);
        return { bodyMd: current.notebookMd, revision: current.notebookRevision };
      },
      async logEvent(input) {
        // A run logs findings and fixes; changes to its instructions are logged by revise_instructions.
        const event = await scouts.watches.logEvent(scout.id, runId, ScoutEventInputSchema.parse({ ...input, kind: input.kind === "fix" ? "fix" : "note" }));
        changed(scout.id);
        return { eventId: event.id };
      },
      async reviseInstructions({ oldText, newText, reason }) {
        const current = await scouts.getScout(scout.id);
        const instructions = editOnce(current.instructions, oldText, newText, "your instructions");
        await scouts.updateScout(scout.id, { instructions });
        const quote = (text: string) => (text ? text.replace(/^/gm, "> ") : "> (nothing)");
        const event = await scouts.watches.logEvent(scout.id, runId, {
          kind: "change",
          title: `Revised its instructions: ${reason.split("\n")[0]!.slice(0, 200)}`,
          bodyMd: `${reason}\n\n**Before**\n\n${quote(oldText)}\n\n**After**\n\n${quote(newText)}`.slice(0, 8000),
        });
        changed(scout.id);
        return { revised: true, eventId: event.id, note: "Later runs use the new instructions." };
      },
      async writeNotebook(bodyMd, note) {
        if (bodyMd.length > NOTEBOOK_MAX_CHARS) {
          throw new Error(
            `The notebook is ${bodyMd.length} characters; the limit is ${NOTEBOOK_MAX_CHARS}. It holds only the current status. Move history to log_event, recipes and lessons to remember, then write the whole notebook again with write_notebook.`,
          );
        }
        const revision = await scouts.writeNotebook(scout.id, bodyMd, { runId, note: note ?? null });
        if (!outputs.notebookRevisions.includes(revision)) outputs.notebookRevisions.push(revision);
        return { revision };
      },
      async getState() {
        return (await scouts.getScout(scout.id)).state;
      },
      async setState(state) {
        await scouts.setState(scout.id, state);
      },
      async recordAlert(input) {
        const res = await store.recordAlert(RecordAlertInputSchema.parse(tag(input)));
        recorded(res.item);
        return { itemId: res.item.id, status: res.item.status, deduplicated: res.deduplicated, reopened: res.reopened };
      },
      async recordUpdate(input) {
        const res = await store.recordUpdate(RecordUpdateInputSchema.parse(tag(input)));
        recorded(res.item);
        return { itemId: res.item.id, status: res.item.status, deduplicated: res.deduplicated };
      },
      async recordDecision(input) {
        const { waitSeconds, ...parsed } = RecordDecisionInputSchema.parse(tag(input));
        const res = await store.recordDecision(parsed);
        recorded(res.item);
        if (!waitSeconds) return { itemId: res.item.id, status: res.item.status, deduplicated: res.deduplicated };
        const waited = await store.waitForDecision(res.item.id, waitSeconds * 1000);
        return {
          itemId: res.item.id,
          status: waited.item.status,
          timedOut: waited.timedOut,
          resolution: waited.item.latestResolution,
        };
      },
      async waitForDecision(itemId, timeoutSeconds) {
        const input = WaitForDecisionInputSchema.parse({ itemId, timeoutSeconds });
        const waited = await store.waitForDecision(input.itemId, input.timeoutSeconds * 1000);
        return {
          itemId,
          status: waited.item.status,
          timedOut: waited.timedOut,
          resolution: waited.item.latestResolution,
        };
      },
      async listItems(input) {
        return { items: await store.listItems(ListItemsInputSchema.parse(input)) };
      },
      async getItem(itemId) {
        const item = await store.getItem({ itemId });
        if (!item) throw new VectorError(`Item not found: ${itemId}`, "NOT_FOUND", 404);
        return item;
      },
      async notify(input) {
        const parsed = ScoutNotifyInputSchema.parse(input);
        const res = await store.recordUpdate(
          RecordUpdateInputSchema.parse(
            tag({
              ...parsed,
              category: "notification",
              // The web app shows a desktop notification for these.
              metadata: { ...parsed.metadata, notify: true },
            }),
          ),
        );
        recorded(res.item);
        return { itemId: res.item.id, deduplicated: res.deduplicated };
      },
      async sendWebhook(target, event, payload) {
        const hook = scout.webhooks.find((w) => w.name === target);
        if (!hook) {
          const names = scout.webhooks.map((w) => w.name).join(", ") || "none";
          throw new Error(`No webhook target named ${target}. Targets: ${names}.`);
        }
        const body = JSON.stringify({ scout: scout.name, runId, event, payload, sentAt: nowIso() });
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "x-vector-event": event,
          "x-vector-scout": scout.name,
        };
        if (hook.secret) headers["x-vector-signature-256"] = `sha256=${await signWebhookPayload(hook.secret, body)}`;
        const res = await fetch(hook.url, { method: "POST", headers, body, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`The webhook answered ${res.status} ${res.statusText}.`);
        outputs.webhooksSent += 1;
        return { status: res.status };
      },
      log,
    };
  }

  private async handleItemChange(change: StoreChangeEvent): Promise<void> {
    if (this.closed) return;
    if (change.reason === "false_alarm") {
      await this.learnFromFalseAlarm(change).catch((err) => console.error("false-alarm run failed to start:", err));
    }
    const scouts = await this.scouts.listScouts();
    for (const scout of scouts) {
      if (!scout.enabled) continue;
      // A scout never wakes itself.
      if (change.item.source === scoutSource(scout.name)) continue;
      const trigger = scout.triggers.find(
        (t): t is Extract<ScoutTrigger, { kind: "event" }> => t.kind === "event" && eventMatches(t, change),
      );
      if (!trigger) continue;
      const last = this.lastEventRun.get(scout.id) ?? 0;
      if (Date.now() - last < trigger.cooldownSeconds * 1000) continue;
      this.lastEventRun.set(scout.id, Date.now());
      const item = change.item;
      await this.dispatch(scout.id, {
        kind: "event",
        detail: {
          change: CHANGE_NAMES[change.type],
          itemId: item.id,
          kind: item.kind,
          title: item.title,
          summary: item.summary,
          status: item.status,
          severity: item.severity,
          category: item.category,
          source: item.source,
        },
      });
    }
  }

  /** A person or agent closed a scout's alert as a false alarm: start a run so the scout learns now. */
  private async learnFromFalseAlarm(change: StoreChangeEvent): Promise<void> {
    const item = change.item;
    if (item.kind !== "alert" || !item.source?.startsWith("scout:")) return;
    const scout = await this.scouts.findScout(item.source.slice("scout:".length));
    if (!scout || scoutSource(scout.name) !== item.source) return;
    const via = change.mcpEvent?.payload.resolvedVia;
    const note = change.mcpEvent?.payload.note;
    await this.dispatch(scout.id, {
      kind: "feedback",
      detail: {
        itemId: item.id,
        dedupeKey: ownKey(item.source, item.dedupeKey),
        title: item.title,
        reason: change.reason,
        closedBy: via === "ui" ? "person" : "agent",
        note: typeof note === "string" ? note : null,
      },
    });
  }

  /** Start interval runs that are due, and runs for watches whose wake has come. */
  async tick(now = new Date()): Promise<void> {
    if (this.closed) return;
    for (const scout of await this.scouts.listScouts()) {
      if (!scout.enabled) continue;
      await this.tickInterval(scout, now);
      const due = await this.scouts.watches.dueWakes(scout.id, now);
      if (!due.length) continue;
      await this.dispatch(scout.id, {
        kind: "scheduled",
        detail: { watches: due.map(({ watch, wake }) => ({ key: watch.key, title: watch.title, at: wake.at, reason: wake.reason })) },
      });
    }
  }

  private async tickInterval(scout: Scout, now: Date): Promise<void> {
    if (!scout.nextRunAt || new Date(scout.nextRunAt) > now) return;
    const minutes = intervalMinutes(scout);
    if (minutes === null) {
      await this.scouts.setNextRunAt(scout.id, null);
      return;
    }
    await this.scouts.setNextRunAt(scout.id, new Date(now.getTime() + minutes * 60_000).toISOString());
    await this.dispatch(scout.id, { kind: "interval", detail: { everyMinutes: minutes, dueAt: scout.nextRunAt } });
  }
}
