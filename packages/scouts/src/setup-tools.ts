import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { SetupHost } from "./host.ts";
import { mergeState } from "./tools.ts";
import { watchTools } from "./watch-tools.ts";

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
        "ask",
        "Ask the person one question with 2 to 5 options they can click. Use it whenever the answer is a choice, such as which repo, how often, or which severity. They can also type their own answer. After you call it, end your turn: the answer arrives as their next message.",
        {
          question: z.string().describe("One short question."),
          options: z
            .array(z.object({ label: z.string().describe("A few words."), description: z.string().optional().describe("One short sentence.") }))
            .min(2)
            .max(5),
          multiSelect: z.boolean().default(false).describe("True when more than one option may apply."),
        },
        guard(async ({ question, options, multiSelect }) => {
          await host.ask(question, options, multiSelect);
          return "The person sees the question. End your turn now and wait for their answer.";
        }),
        { annotations: READ_ONLY },
      ),
      tool(
        "save_scout",
        `Create the scout, or change it. Send only the fields to change. The first call creates it and needs name, title and instructions.
Fields:
- name: lowercase letters, digits and -, up to 63 characters. Set once; it cannot change.
- title, description: what the person sees.
- instructions: Markdown. The scout's whole job: what to check, how, the thresholds, and when to report what.
- triggers: an array. {"kind":"interval","everyMinutes":60}; {"kind":"event","changes":["created"],"itemKinds":["alert"],"severities":["P0","P1"],"sources":["…"],"categories":["…"],"cooldownSeconds":0}; {"kind":"webhook"}. An empty array means it runs only when started.
- model (default claude-opus-5-5), effort (low|medium|high|xhigh|max), maxTurns, maxBudgetUsd, timeoutMinutes, cwd.
- checkerModel: set it (claude-haiku-5-5) to run routine interval wakes as cheap checker runs that only re-read saved signal recipes and escalate to the main model; null runs every wake on the main model.
- webhooks: [{"name":"ops","url":"https://…","secret":"…"}], the targets the scout may post to.
- mcpServers: extra MCP servers in Claude Code format.
- enabled: boolean.`,
        {
          name: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          instructions: z.string().optional(),
          triggers: z.array(z.record(z.string(), z.unknown())).optional(),
          model: z.string().optional(),
          checkerModel: z.string().nullable().optional(),
          effort: z.string().nullable().optional(),
          maxTurns: z.number().nullable().optional(),
          maxBudgetUsd: z.number().nullable().optional(),
          timeoutMinutes: z.number().nullable().optional(),
          cwd: z.string().nullable().optional(),
          webhooks: z.array(z.record(z.string(), z.unknown())).optional(),
          mcpServers: z.record(z.string(), z.unknown()).optional(),
          enabled: z.boolean().optional(),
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
        { bodyMd: z.string(), note: z.string().max(400).optional() },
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
        "start_run",
        "Start one run of the scout now, even while it is off. For fresh data, such as how a pull request or service is doing now, start a run with a reason that says what to check (\"re-check pr:owner/repo#812 now\"): the scout does it first and answers in its summary. If a run is going, the request rides on the next run; the result has liveRunId so you can peek at the current one. Follow it with peek_run and read the outcome with get_run.",
        { reason: z.string().max(2000).optional().describe("What the run must check or answer. Leave it out for a plain test run.") },
        guard(async ({ reason }) => {
          await needScout();
          return host.startRun(reason?.trim() || null);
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
        "peek_run",
        "Look at a run while it works, without waiting: its status, tier, trigger and activity log. Leave out runId for the run going now, or the latest one. Pass the returned next as after to get only the entries since your last peek.",
        {
          runId: z.string().optional(),
          after: z.number().int().min(0).optional().describe("The next value from the last peek. Leave it out for the latest entries."),
        },
        guard(async ({ runId, after }) => {
          await needScout();
          return host.peekRun(runId ?? null, after ?? null);
        }),
        { annotations: READ_ONLY },
      ),
      tool(
        "get_timeline",
        "What happened to the scout, newest first: each run (trigger, status, summary, error, cost, items it raised), each notebook revision, each event it logged (finding, fix or change to its instructions), and each alert, decision and update it raised with its status and alert timeline. Use it to answer what the scout saw, did or reported.",
        { limit: z.number().int().min(1).max(200).default(40) },
        guard(async ({ limit }) => {
          await needScout();
          return host.timeline(limit);
        }),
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
      ...watchTools(host, guard),
    ],
  });
}
