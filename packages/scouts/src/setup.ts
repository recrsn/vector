import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SetupTurnOutcome, SetupTurnParams } from "./host.ts";
import { SETUP_SYSTEM_PROMPT, setupTurnPrompt } from "./setup-prompt.ts";
import { SETUP_MCP_SERVER, createSetupTools } from "./setup-tools.ts";

/** The most one setup turn may spend. */
export const SETUP_TURN_BUDGET_USD = 3;
const SETUP_MAX_TURNS = 60;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function toolLine(name: string, input: unknown): string {
  const short = name.startsWith(`mcp__${SETUP_MCP_SERVER}__`) ? name.slice(SETUP_MCP_SERVER.length + 7) : name;
  const args = JSON.stringify(input);
  return args && args !== "{}" ? `${short} ${clip(args, 160)}` : short;
}

async function relay(params: SetupTurnParams, msg: SDKMessage): Promise<void> {
  const { host } = params;
  if (msg.type === "assistant" && !msg.parent_tool_use_id) {
    for (const block of msg.message.content) {
      if (block.type === "text" && block.text.trim()) await host.message("agent", block.text.trim());
      else if (block.type === "tool_use") await host.message("tool", toolLine(block.name, block.input));
    }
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
    maxTurns: SETUP_MAX_TURNS,
    maxBudgetUsd: SETUP_TURN_BUDGET_USD,
    pathToClaudeCodeExecutable: params.claudePath,
    systemPrompt: { type: "preset", preset: "claude_code", append: SETUP_SYSTEM_PROMPT },
    // Like scouts, the authoring agent has every tool: it must explore.
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    settingSources: ["user"],
    // Saved sessions let the next turn resume this one.
    ...(params.resume ? { resume: params.threadId } : { sessionId: params.threadId }),
    mcpServers: { [SETUP_MCP_SERVER]: createSetupTools(params.host) },
    env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "vector-scouts/0.1.0" },
  };

  try {
    let outcome: SetupTurnOutcome | null = null;
    const prompt = setupTurnPrompt(params.message, !params.resume, params.scoutName);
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
