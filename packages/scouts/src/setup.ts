import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SetupTurnOutcome, SetupTurnParams } from "./host.ts";
import { SETUP_SYSTEM_PROMPT, setupTurnPrompt } from "./setup-prompt.ts";
import { SETUP_MCP_SERVER, createSetupTools } from "./setup-tools.ts";

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Vector's own MCP tools that would let the control thread report or start
 * runs around the scout. It reports nothing itself: it starts a run instead.
 */
const CONTROL_BLOCKED = ["record_alert", "record_decision", "record_update", "update_item", "resolve_decision", "run_scout", "save_scout"].map(
  (t) => `mcp__vector__${t}`,
);

/** [done, in progress] wording for the agent's own tools. */
const OWN_TOOLS: Record<string, [string, string]> = {
  get_scout: ["Read the scout", "Reading the scout"],
  save_scout: ["Saved the scout", "Saving the scout"],
  write_notebook: ["Wrote the notebook", "Writing the notebook"],
  update_state: ["Set starting values", "Setting starting values"],
  start_run: ["Started a run", "Starting a run"],
  get_run: ["Checked the run", "Waiting for the run"],
  peek_run: ["Looked at the run", "Looking at the run"],
  get_timeline: ["Read what the scout did", "Reading what the scout did"],
  list_items: ["Looked at Vector items", "Looking at Vector items"],
  get_item: ["Read a Vector item", "Reading a Vector item"],
  ask: ["Asked a question", "Asking a question"],
  list_watches: ["Read the watches", "Reading the watches"],
  get_watch: ["Read a watch", "Reading a watch"],
  open_watch: ["Opened a watch", "Opening a watch"],
  add_signal: ["Saved a signal", "Saving a signal"],
  retire_signal: ["Retired a signal", "Retiring a signal"],
  close_watch: ["Closed a watch", "Closing a watch"],
  remember: ["Saved a memory", "Saving a memory"],
  forget: ["Deleted a memory", "Deleting a memory"],
  recall: ["Searched memories", "Searching memories"],
};

const VERBS: Record<string, [string, string]> = {
  Bash: ["Ran", "Running"],
  Read: ["Read", "Reading"],
  Write: ["Wrote", "Writing"],
  Edit: ["Edited", "Editing"],
  Grep: ["Searched for", "Searching for"],
  Glob: ["Listed", "Listing"],
  WebFetch: ["Opened", "Opening"],
  WebSearch: ["Searched the web for", "Searching the web for"],
  Task: ["Asked a helper:", "Asking a helper:"],
  Agent: ["Asked a helper:", "Asking a helper:"],
};

/** One plain line for a tool call, as the person sees it. */
export function toolLine(name: string, input: unknown, tense: "done" | "now" = "done"): string {
  const t = tense === "done" ? 0 : 1;
  const args = (input ?? {}) as Record<string, unknown>;
  const str = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
  if (name.startsWith(`mcp__${SETUP_MCP_SERVER}__`)) {
    const own = name.slice(SETUP_MCP_SERVER.length + 7);
    return OWN_TOOLS[own]?.[t] ?? own;
  }
  const verb = VERBS[name]?.[t];
  if (verb) {
    const object =
      name === "Bash"
        ? clip(str("description") || str("command"), 120)
        : clip(str("file_path") || str("pattern") || str("url") || str("query") || str("description"), 120);
    // Bash with a description reads better as the description alone.
    if (name === "Bash" && str("description")) return t === 0 ? object : `${object}…`;
    return object ? `${verb} ${object}` : verb;
  }
  const mcp = name.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return `${mcp[1]}: ${mcp[2]!.replaceAll("_", " ")}`;
  return name;
}

async function relay(params: SetupTurnParams, msg: SDKMessage): Promise<void> {
  const { host } = params;
  if ("parent_tool_use_id" in msg && msg.parent_tool_use_id) return;
  if (msg.type === "stream_event") {
    const event = msg.event;
    if (event.type === "message_start") host.stream({ kind: "reset" });
    else if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
      host.stream({ kind: "tool", name: toolLine(event.content_block.name, {}, "now") });
    } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      host.stream({ kind: "text", text: event.delta.text });
    }
    return;
  }
  if (msg.type === "assistant") {
    let pending: string | null = null;
    for (const block of msg.message.content) {
      if (block.type === "text" && block.text.trim()) {
        await host.message("agent", block.text.trim());
        pending = null;
      } else if (block.type === "tool_use") {
        // The ask tool shows its own card; a tool line for it adds nothing.
        if (block.name !== `mcp__${SETUP_MCP_SERVER}__ask`) await host.message("tool", toolLine(block.name, block.input));
        pending = toolLine(block.name, block.input, "now");
      }
    }
    // While a tool runs, say which; otherwise clear the live line.
    host.stream(pending ? { kind: "tool", name: pending } : { kind: "reset" });
  }
}

/**
 * Run one turn of a setup thread: the person's message in, the agent's
 * replies out through the host. The thread id is the Claude session id, so
 * later turns resume the same conversation. Never throws.
 */
export async function runSetupTurn(params: SetupTurnParams): Promise<SetupTurnOutcome> {
  const { signal } = params;
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();

  const options: Options = {
    abortController,
    cwd: params.cwd,
    model: params.model,
    pathToClaudeCodeExecutable: params.claudePath,
    systemPrompt: { type: "preset", preset: "claude_code", append: SETUP_SYSTEM_PROMPT },
    // Like scouts, the authoring agent has every tool: it must explore.
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    settingSources: ["user"],
    // Stream reply text to the page as it is written.
    includePartialMessages: true,
    // Saved sessions let the next turn resume this one.
    ...(params.resume ? { resume: params.threadId } : { sessionId: params.threadId }),
    mcpServers: { [SETUP_MCP_SERVER]: createSetupTools(params.host) },
    // The control thread edits and reads; the scout's runs do the reporting.
    disallowedTools: CONTROL_BLOCKED,
    env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "vector-scouts/0.1.0" },
  };

  try {
    let outcome: SetupTurnOutcome | null = null;
    const prompt = setupTurnPrompt(params.message, !params.resume, params.scoutName, params.context);
    for await (const msg of params.query({ prompt, options })) {
      await relay(params, msg);
      if (msg.type === "result") {
        const failed = msg.subtype !== "success" || msg.is_error;
        outcome = {
          ok: !failed,
          costUsd: msg.total_cost_usd,
          error: failed
            ? msg.subtype === "success"
              ? msg.result || "The turn ended with an error."
              : msg.errors?.join("\n") || msg.subtype.replaceAll("_", " ")
            : null,
        };
      }
    }
    if (signal.aborted) return { ok: false, costUsd: outcome?.costUsd ?? null, error: "Stopped." };
    return outcome ?? { ok: false, costUsd: null, error: "The turn ended without a result." };
  } catch (err) {
    if (signal.aborted) return { ok: false, costUsd: null, error: "Stopped." };
    return { ok: false, costUsd: null, error: err instanceof Error ? err.message : String(err) };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
