import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { SetupHost } from "./host.ts";
import { mergeState } from "./tools.ts";

/** The in-process MCP server for the authoring agent. */
export const SETUP_MCP_SERVER = "scout_setup";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function guard<A>(fn: (args: A) => Promise<unknown>): (args: A) => Promise<ToolResult> {
  return async (args) => {
    try {
      const value = await fn(args);
      return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
    } catch (err) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export function createSetupTools(host: SetupHost) {
  const needScout = async () => {
    const scout = await host.getScout();
    if (!scout) throw new Error("The scout does not exist yet. Call save_scout with a name first.");
    return scout;
  };
  return createSdkMcpServer({
    name: SETUP_MCP_SERVER,
    version: "0.1.0",
    alwaysLoad: true,
    tools: [
      tool(
        "get_scout",
        "Read the scout as it is saved now: config, instructions, triggers, notebook and state. Returns null before the scout exists. The person can edit it too, so read it before you change it.",
        {},
        guard(async () => (await host.getScout()) ?? { scout: null }),
        { annotations: READ_ONLY },
      ),
      tool(
        "save_scout",
        `Create the scout, or change it. Send only the fields to change. The first call creates it and needs name, title and instructions. The scout stays off: only the person turns it on.
Fields:
- name: lowercase letters, digits and -, up to 63 characters. Set once; it cannot change.
- title, description: what the person sees.
- instructions: Markdown. The scout's whole job: what to check, how, the thresholds, and when to report what.
- triggers: an array. {"kind":"interval","everyMinutes":60}; {"kind":"event","changes":["created"],"itemKinds":["alert"],"severities":["P0","P1"],"sources":["…"],"categories":["…"],"cooldownSeconds":60}; {"kind":"webhook"}. An empty array means it runs only when started.
- model (default claude-opus-5-5), effort (low|medium|high|xhigh|max), maxTurns, maxBudgetUsd, timeoutMinutes, cwd.
- webhooks: [{"name":"ops","url":"https://…","secret":"…"}], the targets the scout may post to.
- mcpServers: extra MCP servers in Claude Code format.`,
        {
          name: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          instructions: z.string().optional(),
          triggers: z.array(z.record(z.string(), z.unknown())).optional(),
          model: z.string().optional(),
          effort: z.string().nullable().optional(),
          maxTurns: z.number().optional(),
          maxBudgetUsd: z.number().nullable().optional(),
          timeoutMinutes: z.number().optional(),
          cwd: z.string().nullable().optional(),
          webhooks: z.array(z.record(z.string(), z.unknown())).optional(),
          mcpServers: z.record(z.string(), z.unknown()).optional(),
        },
        guard(async (args) => {
          const scout = await host.saveScout(args);
          return { saved: true, name: scout.name, enabled: scout.enabled, triggers: scout.triggers };
        }),
        { annotations: WRITE },
      ),
      tool(
        "write_notebook",
        "Replace the scout's notebook: the background it starts from, such as what it watches, where things are, who owns what, and what normal looks like. The scout rewrites it as it learns.",
        { bodyMd: z.string().max(200_000), note: z.string().max(400).optional() },
        guard(async ({ bodyMd, note }) => {
          await needScout();
          return host.writeNotebook(bodyMd, note ?? "Set up by the authoring agent");
        }),
        { annotations: WRITE },
      ),
      tool(
        "update_state",
        "Merge keys into the scout's state: machine data such as baselines, cursors and last-seen ids. A null value removes a key. Put thresholds in the instructions, not here: the scout rewrites its state.",
        { patch: z.record(z.string(), z.unknown()) },
        guard(async ({ patch }) => {
          const scout = await needScout();
          const next = mergeState(scout.state, patch);
          await host.setState(next);
          return { state: next };
        }),
        { annotations: WRITE },
      ),
      tool(
        "start_test_run",
        "Start one run of the scout now, even while it is off. Runs cost money and can report alerts, so ask the person first. Then read the outcome with get_run.",
        {},
        guard(async () => {
          await needScout();
          return host.startRun();
        }),
        { annotations: { ...WRITE, openWorldHint: true } },
      ),
      tool(
        "get_run",
        "Read a run's status, summary, error and the end of its activity log. Waits up to waitSeconds for it to finish.",
        { runId: z.string(), waitSeconds: z.number().int().min(0).max(55).default(30) },
        guard(async ({ runId, waitSeconds }) => host.getRun(runId, waitSeconds)),
        { annotations: READ_ONLY },
      ),
      tool(
        "list_items",
        "List Vector items (alerts, decisions, updates) to see what already arrives and from where. Filters: kind, status, severity, source, category, limit.",
        {
          kind: z.enum(["decision", "alert", "update"]).optional(),
          status: z.string().optional(),
          severity: z.enum(["P0", "P1", "P2", "info"]).optional(),
          source: z.string().optional(),
          category: z.string().optional(),
          limit: z.number().int().min(1).max(100).optional(),
        },
        guard(async (args) => host.listItems(args)),
        { annotations: READ_ONLY },
      ),
      tool(
        "get_item",
        "Read one Vector item by id.",
        { itemId: z.string() },
        guard(async ({ itemId }) => host.getItem(itemId)),
        { annotations: READ_ONLY },
      ),
    ],
  });
}
