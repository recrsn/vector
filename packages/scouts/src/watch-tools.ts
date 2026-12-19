import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { WatchHost } from "./host.ts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type Guard = <A>(fn: (args: A) => Promise<unknown>) => (args: A) => Promise<ToolResult>;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const signal = z.object({
  key: z.string().optional().describe("Stable id within the watch, such as checkout-5xx. Defaults to a slug of the name."),
  name: z.string().describe("What to watch, such as Checkout 5xx rate."),
  how: z
    .string()
    .optional()
    .describe("The recipe that reads it: the MCP tool and its arguments, the command, the query or the URL. Precise enough to repeat without searching."),
  expect: z.string().optional().describe("The healthy result, such as below 0.5% over 15 minutes."),
  unit: z.string().nullable().optional().describe("When the signal reads a number: its unit, such as %, ms or req/s."),
  limit: z.number().nullable().optional().describe("When the signal reads a number: the value that must not be crossed, in the unit, such as 0.5. Charts draw it."),
});

const watchKey = z
  .string()
  .describe("The subject's canonical name: pr:<owner>/<repo>#<number> for a pull request, deploy:<env>/<id> for a deploy, service:<name> for a service.");

/** Tools for watches, signals and memories, shared by runs and the setup thread. */
export function watchTools(host: WatchHost, guard: Guard) {
  return [
    tool(
      "list_watches",
      "List the scout's watches with their signals and last results: open ones first, then recently closed ones.",
      { open: z.boolean().optional().describe("True for open watches only.") },
      guard(async (args) => host.listWatches(args)),
      { annotations: READ_ONLY },
    ),
    tool(
      "get_watch",
      "Read one watch by id or key, with each signal's recent check results.",
      { watch: z.string().describe("Watch id or key.") },
      guard(async (args) => host.getWatch(args)),
      { annotations: READ_ONLY },
    ),
    tool(
      "open_watch",
      "Watch a subject, such as a pull request that shipped. Creates the watch, or returns the one with this key and adds the signals to it. start=true starts its window now: use it when the subject is live, such as when its deploy finished. Without start, a new watch waits as pending. checkAt or checkInMinutes, with checkReason, sets when Vector wakes you to look at it again; checkAt null clears it.",
      {
        key: watchKey,
        title: z.string().optional().describe("What the person reads, such as #812 Faster checkout retries."),
        url: z.string().optional(),
        detailsMd: z.string().optional().describe("What changed and why it needs watching."),
        windowMinutes: z.number().int().min(1).optional().describe("How long to watch once started. Default 120."),
        start: z.boolean().optional(),
        checkAt: z
          .string()
          .nullable()
          .optional()
          .describe("ISO 8601 time with offset, such as 2026-12-20T10:00:00+05:30, to look at this watch again. Null clears it."),
        checkInMinutes: z.number().int().min(1).optional().describe("Look again this many minutes from now. Use it instead of checkAt."),
        checkReason: z.string().optional().describe("What to look at then, such as Confirm the 24-hour soak is clean and close the watch."),
        signals: z.array(signal).optional(),
      },
      guard(async (args) => host.openWatch(args)),
      { annotations: WRITE },
    ),
    tool(
      "add_signal",
      "Add a signal, or change the one with its key. Give a watch to tie it to that subject; leave watch out for a standing signal checked on every run. Update the recipe (how) whenever you find a better way to read it.",
      { watch: z.string().optional().describe("Watch id or key. Leave out for a standing signal."), ...signal.shape },
      guard(async (args) => host.addSignal(args)),
      { annotations: WRITE },
    ),
    tool(
      "retire_signal",
      "Stop checking a signal, with the reason. Use it for a request you cannot check or that no longer applies.",
      { signalId: z.string(), note: z.string().describe("Why it is retired.") },
      guard(async (args) => host.retireSignal(args)),
      { annotations: WRITE },
    ),
    tool(
      "close_watch",
      "Give a watch its verdict: verified (every signal stayed healthy for the window), regressed (a signal broke because of the subject), inconclusive (not enough data), expired (the subject never shipped) or cancelled. Then report it: record_alert for regressed, record_update for verified.",
      {
        watch: z.string().describe("Watch id or key."),
        verdict: z.enum(["verified", "regressed", "inconclusive", "expired", "cancelled"]),
        summaryMd: z.string().describe("Why: the readings that decided it."),
      },
      guard(async (args) => host.closeWatch(args)),
      { annotations: WRITE },
    ),
    tool(
      "remember",
      "Save a memory under a key, replacing the one with that key: a recipe (how to find deploys), a cursor (the last deploy seen), or a lesson (checkout p99 is noisy 18:00 to 20:00 IST). Every run starts with all memories.",
      {
        key: z.string().describe("Stable name, such as deploy-recipe or deploy-cursor."),
        scope: z.string().optional().describe("What it is about: scout (default), a service, or a subject key."),
        body: z.string(),
      },
      guard(async (args) => host.remember(args)),
      { annotations: WRITE },
    ),
    tool(
      "forget",
      "Delete a memory that is wrong or no longer useful.",
      { key: z.string() },
      guard(async ({ key }) => host.forget(key)),
      { annotations: WRITE },
    ),
    tool(
      "recall",
      "Search memories by text or scope, newest first.",
      { query: z.string().optional(), scope: z.string().optional() },
      guard(async (args) => host.recall(args)),
      { annotations: READ_ONLY },
    ),
  ];
}

/** The watch tools a checker run may use: it reads, and never changes watches or memories. */
export const CHECKER_WATCH_TOOLS = new Set(["list_watches", "get_watch", "recall"]);

/** Saving check results is for runs only: the setup thread does not monitor. */
export function checkTool(host: { recordChecks(input: Record<string, unknown>): Promise<unknown> }, guard: Guard) {
  return tool(
    "record_checks",
    "Save the results of checking signals, one entry per signal: ok when it meets its expectation, breach when it does not, unknown when you could not read it. Send every signal you checked in one call.",
    {
      checks: z
        .array(
          z.object({
            signalId: z.string(),
            status: z.enum(["ok", "breach", "unknown"]),
            value: z.string().optional().describe("The reading, such as 0.21%."),
            number: z.number().optional().describe("When the reading is a number: that number alone, in the signal's unit, such as 0.21. Charts use it."),
            note: z.string().optional().describe("Context, or why it could not be read."),
          }),
        )
        .min(1),
    },
    guard(async (args) => host.recordChecks(args)),
    { annotations: WRITE },
  );
}
