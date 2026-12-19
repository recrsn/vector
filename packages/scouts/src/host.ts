import type { Scout, ScoutLogEntry, ScoutRun, ScoutRunMemory, ScoutRunTier } from "@vector/shared";
import type { query } from "@anthropic-ai/claude-agent-sdk";

/**
 * What a run may do in Vector. The server implements it, bound to one scout
 * and one run. Arguments arrive as the model sent them; the host validates
 * them and throws on bad input.
 */
export type ScoutHost = {
  readNotebook(): Promise<{ bodyMd: string; revision: number }>;
  writeNotebook(bodyMd: string, note?: string): Promise<{ revision: number }>;
  getState(): Promise<Record<string, unknown>>;
  setState(state: Record<string, unknown>): Promise<void>;
  recordAlert(input: Record<string, unknown>): Promise<unknown>;
  recordUpdate(input: Record<string, unknown>): Promise<unknown>;
  recordDecision(input: Record<string, unknown>): Promise<unknown>;
  waitForDecision(itemId: string, timeoutSeconds: number): Promise<unknown>;
  listItems(input: Record<string, unknown>): Promise<unknown>;
  getItem(itemId: string): Promise<unknown>;
  notify(input: Record<string, unknown>): Promise<unknown>;
  sendWebhook(target: string, event: string, payload: unknown): Promise<{ status: number }>;
  /** Save the results of checking signals. Only runs check. */
  recordChecks(input: Record<string, unknown>): Promise<unknown>;
  /** Ask Vector for an analyst run after this one. Only checker runs escalate. */
  escalate(reasons: string[]): Promise<unknown>;
  /** Log a finding, repair or change in the scout's history. */
  logEvent(input: Record<string, unknown>): Promise<unknown>;
  /** Replace one passage of the scout's own instructions, and log the change. Only analyst runs revise. */
  reviseInstructions(input: { oldText: string; newText: string; reason: string }): Promise<unknown>;
  log(entry: Omit<ScoutLogEntry, "at">): void;
} & WatchHost;

/**
 * Watches, signals and memories. A run and the setup thread both use them;
 * the server tags each write with who made it.
 */
export interface WatchHost {
  listWatches(input: Record<string, unknown>): Promise<unknown>;
  getWatch(input: Record<string, unknown>): Promise<unknown>;
  openWatch(input: Record<string, unknown>): Promise<unknown>;
  addSignal(input: Record<string, unknown>): Promise<unknown>;
  retireSignal(input: Record<string, unknown>): Promise<unknown>;
  closeWatch(input: Record<string, unknown>): Promise<unknown>;
  remember(input: Record<string, unknown>): Promise<unknown>;
  forget(key: string): Promise<unknown>;
  recall(input: Record<string, unknown>): Promise<unknown>;
}

/** The SDK's query function. Tests pass a fake. */
export type QueryFn = typeof query;

export interface RunScoutParams {
  scout: Scout;
  run: ScoutRun;
  previousRun: ScoutRun | null;
  /** Checker runs use scout.checkerModel and only check signals. */
  tier: ScoutRunTier;
  /** Open watches, standing signals and memories at the start of the run. */
  memory: ScoutRunMemory;
  host: ScoutHost;
  query: QueryFn;
  /** Absolute path of the `claude` executable. */
  claudePath: string;
  cwd: string;
  signal: AbortSignal;
}

export interface ScoutRunOutcome {
  status: "succeeded" | "failed" | "cancelled";
  numTurns: number | null;
  costUsd: number | null;
  resultText: string | null;
  error: string | null;
}

/**
 * What the authoring agent may do. The server implements it, bound to one
 * setup thread. Arguments arrive as the model sent them; the host validates.
 */
export type SetupHost = {
  /** The thread's scout, or null before the agent creates it. */
  getScout(): Promise<Scout | null>;
  /** Create the scout (off) or patch it. Returns the saved scout. */
  saveScout(input: Record<string, unknown>): Promise<Scout>;
  writeNotebook(bodyMd: string, note?: string): Promise<{ revision: number }>;
  setState(state: Record<string, unknown>): Promise<void>;
  /** Start a manual run of the scout; the reason is what the run must look at. */
  startRun(reason: string | null): Promise<unknown>;
  /** Read a run; wait up to `waitSeconds` for it to finish. */
  getRun(runId: string, waitSeconds: number): Promise<unknown>;
  /** A run's status and its log from entry `after` on, without waiting. Null runId: the live or latest run. */
  peekRun(runId: string | null, after: number | null): Promise<unknown>;
  listItems(input: Record<string, unknown>): Promise<unknown>;
  getItem(itemId: string): Promise<unknown>;
  /** What happened to the scout, newest first: runs, notebook revisions and the items it raised. */
  timeline(limit: number): Promise<unknown>;
  /** Add a line to the thread the person sees. */
  message(role: "agent" | "tool" | "error", text: string): Promise<void>;
  /** Show the person a question with options to click. */
  ask(question: string, options: { label: string; description?: string }[], multiSelect: boolean): Promise<void>;
  /** Live progress that is not stored: reply text as it streams, or the tool in use. */
  stream(event: SetupStreamEvent): void;
} & WatchHost;

export type SetupStreamEvent = { kind: "text"; text: string } | { kind: "tool"; name: string } | { kind: "reset" };

export interface SetupTurnParams {
  threadId: string;
  /** False on the first turn: the session is created, not resumed. */
  resume: boolean;
  message: string;
  host: SetupHost;
  query: QueryFn;
  claudePath: string;
  cwd: string;
  model: string;
  /** The scout's name when it exists; the first turn mentions it. */
  scoutName: string | null;
  /** What Vector found on the machine, for the first turn. */
  context: string | null;
  signal: AbortSignal;
}

export interface SetupTurnOutcome {
  ok: boolean;
  costUsd: number | null;
  error: string | null;
}
