// Minimal MCP Apps (io.modelcontextprotocol/ui, SEP-1865) JSON-RPC postMessage bridge
import type { VectorItem } from "@vector/shared";
import type { ActionIntent } from "../lib/actions.ts";


interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class McpAppBridge {
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly listeners = new Set<
    (method: string, params: Record<string, unknown>) => void
  >();

  constructor() {
    window.addEventListener("message", this.onMessage);
  }

  private onMessage = (event: MessageEvent) => {
    const data = event.data as Record<string, unknown> | null;
    if (!data || data.jsonrpc !== "2.0") return;

    if (typeof data.id === "number" && this.pending.has(data.id)) {
      const entry = this.pending.get(data.id)!;
      this.pending.delete(data.id);
      if (data.error && typeof data.error === "object") {
        const msg =
          (data.error as { message?: string }).message ?? "MCP host error";
        entry.reject(new Error(msg));
      } else {
        entry.resolve(data.result);
      }
      return;
    }

    if (typeof data.method === "string") {
      const params = (data.params ?? {}) as Record<string, unknown>;
      for (const listener of this.listeners) {
        listener(data.method, params);
      }
    }
  };

  onNotification(
    fn: (method: string, params: Record<string, unknown>) => void,
  ): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`MCP host timed out on ${method}`));
        }
      }, 15000);
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
  }

  async initialize(): Promise<void> {
    try {
      await this.request("ui/initialize", {
        appInfo: { name: "vector-mcp-ui", version: "0.1.0" },
        protocolVersion: "2026-01-26",
      });
      this.notify("ui/notifications/initialized");
    } catch {
      // Allow standalone preview outside an MCP host
    }
  }

  async callTool<T = unknown>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    return this.request<T>("tools/call", { name, arguments: args });
  }
}

export function extractStructuredPayload<T>(raw: unknown): T | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.structuredContent && typeof obj.structuredContent === "object") {
    return obj.structuredContent as T;
  }
  if (Array.isArray(obj.content)) {
    const first = obj.content[0] as { text?: string } | undefined;
    if (first?.text) {
      try {
        return JSON.parse(first.text) as T;
      } catch {
        return null;
      }
    }
  }
  return obj as T;
}

/** Send an action through the MCP host. Returns the item in its new state. */
export async function actInHost(
  bridge: McpAppBridge,
  item: VectorItem,
  intent: ActionIntent,
  note?: string,
): Promise<VectorItem> {
  const raw =
    intent.type === "resolve"
      ? await bridge.callTool("resolve_decision", {
          itemId: item.id,
          action: intent.action,
          optionId: intent.optionId,
          note,
          expectedRevision: item.revision,
        })
      : await bridge.callTool("update_item", {
          itemId: item.id,
          status: intent.status,
          note,
        });
  const result = raw as { isError?: boolean } | null;
  const parsed = extractStructuredPayload<{ item?: VectorItem }>(raw);
  if (result?.isError || !parsed?.item) {
    throw new Error("The action was not saved. Try again.");
  }
  return parsed.item;
}
