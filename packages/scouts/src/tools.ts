import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ScoutHost } from "./host.ts";
import { CHECKER_WATCH_TOOLS, checkTool, watchTools } from "./watch-tools.ts";

/** The in-process MCP server name. Tools show to the model as mcp__vector__<name>. */
export const SCOUT_MCP_SERVER = "vector";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

function fail(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/** Run a handler and turn a thrown error into a tool error the model can read. */
function guard<A>(fn: (args: A) => Promise<unknown>): (args: A) => Promise<ToolResult> {
  return async (args) => {
    try {
      return ok(await fn(args));
    } catch (err) {
      return fail(err);
    }
  };
}

const severity = z.enum(["P0", "P1", "P2", "info"]);
const links = z.array(z.object({ label: z.string(), url: z.string() })).max(24).optional();
const metadata = z.record(z.string(), z.unknown()).optional();
const summary = z
  .string()
  .describe("The lede: who, what, where, when, why and how that apply, in 40 words or fewer.");
const bodyMd = z.string().optional().describe("Markdown details: evidence, numbers, links, next steps.");

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

/** Replace exactly one occurrence of `oldText`. */
export function editOnce(body: string, oldText: string, newText: string, what = "the notebook"): string {
  if (!oldText) throw new Error("oldText is empty.");
  const first = body.indexOf(oldText);
  if (first === -1) throw new Error(`oldText does not occur in ${what}. Read it again.`);
  if (body.indexOf(oldText, first + oldText.length) !== -1) {
    throw new Error("oldText occurs more than once. Include more surrounding text.");
  }
  return body.slice(0, first) + newText + body.slice(first + oldText.length);
}

/** Merge `patch` into `state`: a null value removes the key. */
export function mergeState(state: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next = { ...state };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

export function createScoutTools(host: ScoutHost) {
  return createSdkMcpServer({
    name: SCOUT_MCP_SERVER,
    version: "0.1.0",
    alwaysLoad: true,
    tools: [
      tool(
        "read_notebook",
        "Read your notebook: the Markdown document you keep current between runs.",
        {},
        guard(async () => host.readNotebook()),
        { annotations: READ_ONLY },
      ),
      tool(
        "write_notebook",
        "Replace your whole notebook. Keep it a current picture, not a log: rewrite stale sections. Each write keeps a revision.",
        {
          bodyMd: z.string().describe("The complete new notebook in Markdown."),
          note: z.string().max(400).optional().describe("One line on what changed."),
        },
        guard(async ({ bodyMd, note }) => host.writeNotebook(bodyMd, note)),
        { annotations: WRITE },
      ),
      tool(
        "edit_notebook",
        "Replace one passage of your notebook. oldText must occur exactly once.",
        {
          oldText: z.string().min(1),
          newText: z.string(),
          note: z.string().max(400).optional(),
        },
        guard(async ({ oldText, newText, note }) => {
          const { bodyMd } = await host.readNotebook();
          return host.writeNotebook(editOnce(bodyMd, oldText, newText), note);
        }),
        { annotations: WRITE },
      ),
      tool(
        "log_event",
        "Log something in your history, which the person reads as a timeline below your notebook: a finding worth keeping (note), a repair to one of your recipes or scripts (fix), or anything that happened that the notebook no longer needs to say. Use it instead of dated sections in the notebook.",
        {
          kind: z.enum(["note", "fix"]).optional().describe("note (default) or fix."),
          title: z.string().max(240).describe("One line, such as Fixed eu-red.sh: its time window ended tomorrow."),
          bodyMd: z.string().max(8000).optional().describe("Details: evidence, what changed, links."),
        },
        guard(async (args) => host.logEvent(args)),
        { annotations: WRITE },
      ),
      tool(
        "revise_instructions",
        "Replace one passage of your own instructions, for every later run. Use it when they are wrong or out of date, such as a renamed workflow or a step that no longer works, or to keep a lesson that changes how you work. oldText must occur exactly once. Vector logs the change with your reason. Do not loosen a threshold, drop a check, or widen what you may change: ask the person with record_decision instead.",
        {
          oldText: z.string().min(1),
          newText: z.string(),
          reason: z.string().min(1).max(1000).describe("Why: the evidence that the old text is wrong."),
        },
        guard(async (args) => host.reviseInstructions(args)),
        { annotations: WRITE },
      ),
      tool(
        "get_state",
        "Read your JSON state: cursors, baselines, last-seen ids and counters.",
        {},
        guard(async () => host.getState()),
        { annotations: READ_ONLY },
      ),
      tool(
        "update_state",
        "Merge keys into your JSON state. A null value removes the key. Set replace=true to replace the whole state.",
        {
          patch: z.record(z.string(), z.unknown()),
          replace: z.boolean().optional(),
        },
        guard(async ({ patch, replace }) => {
          const next = replace ? patch : mergeState(await host.getState(), patch);
          await host.setState(next);
          return next;
        }),
        { annotations: WRITE },
      ),
      tool(
        "record_alert",
        "Report a problem that needs attention. dedupeKey is the alert's identity: report the same key on every check with the latest data, and state=resolved when it recovers.",
        {
          title: z.string().max(240),
          summary,
          bodyMd,
          dedupeKey: z.string().max(240),
          severity: severity.optional(),
          state: z.enum(["firing", "resolved"]).optional(),
          category: z.string().max(64).optional(),
          links,
          metadata,
        },
        guard(async (args) => host.recordAlert(args)),
        { annotations: WRITE },
      ),
      tool(
        "record_update",
        "Report progress or a finding the person does not need to act on.",
        {
          title: z.string().max(240),
          summary,
          bodyMd,
          dedupeKey: z.string().max(240).optional(),
          severity: severity.optional(),
          category: z.string().max(64).optional(),
          links,
          metadata,
        },
        guard(async (args) => host.recordUpdate(args)),
        { annotations: WRITE },
      ),
      tool(
        "record_decision",
        "Ask the person to decide. Without options they answer Approve or Deny. Set waitSeconds (max 55) to wait for the answer; if timedOut is true, call wait_for_decision.",
        {
          title: z.string().max(240),
          summary,
          bodyMd,
          dedupeKey: z.string().max(240).optional(),
          severity: severity.optional(),
          category: z.string().max(64).optional(),
          options: z
            .array(
              z.object({
                id: z.string().max(64),
                label: z.string().max(120),
                description: z.string().max(400).optional(),
                style: z.enum(["primary", "danger", "neutral"]).optional(),
              }),
            )
            .max(12)
            .optional(),
          multiSelect: z.boolean().optional(),
          waitSeconds: z.number().int().min(0).max(55).optional(),
          links,
          metadata,
        },
        guard(async (args) => host.recordDecision(args)),
        { annotations: WRITE },
      ),
      tool(
        "wait_for_decision",
        "Wait for the person's answer to a decision.",
        { itemId: z.string(), timeoutSeconds: z.number().int().min(1).max(55).optional() },
        guard(async ({ itemId, timeoutSeconds }) => host.waitForDecision(itemId, timeoutSeconds ?? 50)),
        { annotations: READ_ONLY },
      ),
      tool(
        "list_items",
        "List Vector decisions, alerts and updates, newest first.",
        {
          kind: z.enum(["decision", "alert", "update"]).optional(),
          status: z.string().optional(),
          source: z.string().optional(),
          category: z.string().optional(),
          search: z.string().max(200).optional(),
          limit: z.number().int().min(1).max(200).optional(),
        },
        guard(async (args) => host.listItems(args)),
        { annotations: READ_ONLY },
      ),
      tool(
        "get_item",
        "Read one Vector item with its timeline and answers.",
        { itemId: z.string() },
        guard(async ({ itemId }) => host.getItem(itemId)),
        { annotations: READ_ONLY },
      ),
      tool(
        "notify",
        "Send the person a desktop notification. Use it only for something they must see now; it also shows in Updates.",
        {
          title: z.string().max(240),
          summary,
          bodyMd,
          severity: severity.optional(),
          dedupeKey: z.string().max(240).optional(),
          metadata,
        },
        guard(async (args) => host.notify(args)),
        { annotations: WRITE },
      ),
      tool(
        "send_webhook",
        "POST a JSON event to one of your configured webhook targets.",
        {
          target: z.string().describe("The target's name from your configuration."),
          event: z.string().max(120).describe("A short event name, such as release.blocked."),
          payload: z.record(z.string(), z.unknown()),
        },
        guard(async ({ target, event, payload }) => host.sendWebhook(target, event, payload)),
        { annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
      ),
      ...watchTools(host, guard),
      checkTool(host, guard),
    ],
  });
}

/**
 * A checker run's tools: save check results, read watches and memories, and
 * escalate. It cannot open or close watches, move a cursor or report.
 */
export function createCheckerTools(host: ScoutHost) {
  return createSdkMcpServer({
    name: SCOUT_MCP_SERVER,
    version: "0.1.0",
    alwaysLoad: true,
    tools: [
      checkTool(host, guard),
      ...watchTools(host, guard).filter((t) => CHECKER_WATCH_TOOLS.has(t.name)),
      tool(
        "escalate",
        "Ask for an analyst run on the main model after you finish. Call it once, with every reason: a new subject found, a pending subject now live, a recipe that failed, or anything that needs judgment.",
        { reasons: z.array(z.string().min(1)).min(1).describe("One short sentence per reason.") },
        guard(async ({ reasons }) => host.escalate(reasons)),
        { annotations: WRITE },
      ),
    ],
  });
}
