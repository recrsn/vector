import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunScoutParams, ScoutRunOutcome } from "./host.ts";
import { checkerRunPrompt, checkerSystemPrompt, scoutRunPrompt, scoutSystemPrompt } from "./prompt.ts";
import { SCOUT_MCP_SERVER, createCheckerTools, createScoutTools } from "./tools.ts";

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Short names for the scout's own tools in the log. */
function toolName(name: string): string {
  return name.startsWith(`mcp__${SCOUT_MCP_SERVER}__`) ? name.slice(SCOUT_MCP_SERVER.length + 7) : name;
}

function logMessage(params: RunScoutParams, msg: SDKMessage): void {
  const { host } = params;
  if (msg.type === "system" && msg.subtype === "init") {
    host.log({ type: "system", text: `Claude Code ${msg.claude_code_version}, model ${msg.model}, cwd ${msg.cwd}` });
    return;
  }
  if (msg.type === "assistant") {
    // Subagent traffic stays out of the log; its parent tool call is enough.
    if (msg.parent_tool_use_id) return;
    for (const block of msg.message.content) {
      if (block.type === "text" && block.text.trim()) {
        host.log({ type: "text", text: clip(block.text.trim(), 4000) });
      } else if (block.type === "tool_use") {
        host.log({ type: "tool", text: `${toolName(block.name)} ${clip(JSON.stringify(block.input), 400)}` });
      }
    }
    return;
  }
  if (msg.type === "user" && !msg.parent_tool_use_id && Array.isArray(msg.message.content)) {
    for (const block of msg.message.content) {
      if (typeof block === "object" && block.type === "tool_result" && block.is_error) {
        const content = typeof block.content === "string" ? block.content : JSON.stringify(block.content);
        host.log({ type: "error", text: clip(content ?? "Tool error", 1000) });
      }
    }
  }
}

/**
 * Run one scout turn on the Claude Agent SDK and return its outcome.
 * Never throws: failures come back as a failed outcome.
 */
export async function runScout(params: RunScoutParams): Promise<ScoutRunOutcome> {
  const { scout, run, previousRun, host, signal } = params;
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();

  const checker = params.tier === "checker";
  const model = checker ? scout.checkerModel : scout.model;
  if (!model) {
    return { status: "failed", numTurns: null, costUsd: null, resultText: null, error: "A checker run needs the scout's checker model." };
  }
  const options: Options = {
    abortController,
    cwd: params.cwd,
    model,
    // The scout's effort is tuned for the main model; a checker uses the model's default.
    ...(scout.effort && !checker ? { effort: scout.effort } : {}),
    ...(scout.maxTurns != null ? { maxTurns: scout.maxTurns } : {}),
    ...(scout.maxBudgetUsd != null ? { maxBudgetUsd: scout.maxBudgetUsd } : {}),
    pathToClaudeCodeExecutable: params.claudePath,
    systemPrompt: { type: "preset", preset: "claude_code", append: checker ? checkerSystemPrompt(scout) : scoutSystemPrompt(scout) },
    // The person chose no tool limits: scouts run unattended with every tool.
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    // User settings bring the person's MCP servers, skills and CLAUDE.md.
    settingSources: ["user"],
    persistSession: false,
    mcpServers: {
      ...scout.mcpServers,
      [SCOUT_MCP_SERVER]: checker ? createCheckerTools(host) : createScoutTools(host),
    },
    env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "vector-scouts/0.1.0" },
  };

  try {
    let outcome: ScoutRunOutcome | null = null;
    const prompt = checker ? checkerRunPrompt(run, params.memory) : scoutRunPrompt(scout, run, previousRun, params.memory);
    for await (const msg of params.query({ prompt, options })) {
      logMessage(params, msg);
      if (msg.type === "result") {
        if (msg.subtype === "success" && !msg.is_error) {
          outcome = {
            status: "succeeded",
            numTurns: msg.num_turns,
            costUsd: msg.total_cost_usd,
            resultText: msg.result || null,
            error: null,
          };
        } else {
          const error =
            msg.subtype === "success"
              ? msg.result || "The run ended with an error."
              : msg.errors?.join("\n") || msg.subtype.replaceAll("_", " ");
          outcome = {
            status: "failed",
            numTurns: msg.num_turns,
            costUsd: msg.total_cost_usd,
            resultText: null,
            error,
          };
        }
      }
    }
    if (signal.aborted) {
      return { ...(outcome ?? { numTurns: null, costUsd: null, resultText: null }), status: "cancelled", error: String(signal.reason ?? "Cancelled") };
    }
    return outcome ?? { status: "failed", numTurns: null, costUsd: null, resultText: null, error: "The run ended without a result." };
  } catch (err) {
    if (signal.aborted) {
      return { status: "cancelled", numTurns: null, costUsd: null, resultText: null, error: String(signal.reason ?? "Cancelled") };
    }
    return {
      status: "failed",
      numTurns: null,
      costUsd: null,
      resultText: null,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
