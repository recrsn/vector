import type { Scout, ScoutLogEntry, ScoutRun } from "@vector/shared";
import type { query } from "@anthropic-ai/claude-agent-sdk";

/**
 * What a run may do in Vector. The server implements it, bound to one scout
 * and one run. Arguments arrive as the model sent them; the host validates
 * them and throws on bad input.
 */
export interface ScoutHost {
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
  log(entry: Omit<ScoutLogEntry, "at">): void;
}

/** The SDK's query function. Tests pass a fake. */
export type QueryFn = typeof query;

export interface RunScoutParams {
  scout: Scout;
  run: ScoutRun;
  previousRun: ScoutRun | null;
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
export interface SetupHost {
  /** The thread's scout, or null before the agent creates it. */
  getScout(): Promise<Scout | null>;
  /** Create the scout (off) or patch it. Returns the saved scout. */
  saveScout(input: Record<string, unknown>): Promise<Scout>;
  writeNotebook(bodyMd: string, note?: string): Promise<{ revision: number }>;
  setState(state: Record<string, unknown>): Promise<void>;
  /** Start a manual run of the scout. */
  startRun(): Promise<unknown>;
  /** Read a run; wait up to `waitSeconds` for it to finish. */
  getRun(runId: string, waitSeconds: number): Promise<unknown>;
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
}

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
