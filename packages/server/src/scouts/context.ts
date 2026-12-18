import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ScoutSetupContext } from "@vector/shared";
import type { VectorStore } from "../store.ts";

/** Tools a scout often watches through. Order is the order shown. */
const TOOLS = ["gh", "kubectl", "docker", "aws", "gcloud", "az", "fly", "vercel", "terraform", "helm", "psql", "redis-cli", "sentry-cli"];

async function run(cmd: string[], timeoutMs = 10_000): Promise<{ ok: boolean; out: string }> {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    return { ok: code === 0, out: (out || err).trim() };
  } catch {
    return { ok: false, out: "" };
  }
}

async function detail(tool: string): Promise<string | null> {
  if (tool === "gh") {
    const res = await run(["gh", "auth", "status"]);
    const account = res.out.match(/account (\S+)/)?.[1];
    return /Logged in to/.test(res.out) ? `signed in${account ? ` as ${account}` : ""}` : "not signed in";
  }
  if (tool === "kubectl") {
    const res = await run(["kubectl", "config", "current-context"]);
    return res.ok && res.out ? `context ${res.out}` : null;
  }
  return null;
}

/** MCP server names from Claude Code's user config. */
async function userMcpServers(): Promise<string[]> {
  try {
    const raw = JSON.parse(await readFile(join(homedir(), ".claude.json"), "utf8")) as { mcpServers?: Record<string, unknown> };
    return Object.keys(raw.mcpServers ?? {}).filter((name) => name !== "vector");
  } catch {
    return [];
  }
}

/** Look at the machine for what a scout could watch. */
export async function gatherSetupContext(store: VectorStore): Promise<ScoutSetupContext> {
  const found = TOOLS.filter((t) => Bun.which(t));
  const [details, mcpServers, items] = await Promise.all([
    Promise.all(found.map(detail)),
    userMcpServers(),
    store.listItems({ limit: 200 }),
  ]);
  const sources = [...new Set(items.map((i) => i.source).filter((s): s is string => Boolean(s) && !s!.startsWith("scout:")))];
  return { tools: found.map((name, i) => ({ name, detail: details[i] ?? null })), mcpServers, sources };
}

/** The context as plain lines for the agent's first turn. */
export function describeSetupContext(ctx: ScoutSetupContext): string {
  const lines = [
    ctx.tools.length ? `- CLIs: ${ctx.tools.map((t) => (t.detail ? `${t.name} (${t.detail})` : t.name)).join(", ")}` : "- CLIs: none of the common ones",
    ctx.mcpServers.length ? `- MCP servers in the person's Claude Code settings: ${ctx.mcpServers.join(", ")}` : null,
    ctx.sources.length ? `- Sources already sending items to Vector: ${ctx.sources.join(", ")}` : null,
  ];
  return lines.filter(Boolean).join("\n");
}
