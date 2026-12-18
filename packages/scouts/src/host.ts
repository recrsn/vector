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
