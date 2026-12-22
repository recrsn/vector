// Glue between the MCP Apps SDK (spec 2026-01-26) and Vector's views.
import type { App, McpUiDisplayMode, McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { VectorItem } from "@vector/shared";
import type { ActionIntent } from "@vector/ui/lib/actions.ts";
import { useEffect, useRef, useState } from "react";

type CallToolResult = Awaited<ReturnType<App["callServerTool"]>>;
type Args = Record<string, unknown>;

export type ViewState<T> =
  | { phase: "waiting" }
  | { phase: "ready"; data: T }
  | { phase: "error"; message: string }
  | { phase: "cancelled" };

/** Host style variables mapped onto Vector's neutral tokens. Primary and destructive stay Vector's own. */
const TOKEN_MAP: Record<string, string> = {
  "--background": "--color-background-primary",
  "--card": "--color-background-secondary",
  "--popover": "--color-background-secondary",
  "--card-foreground": "--color-text-primary",
  "--popover-foreground": "--color-text-primary",
  "--foreground": "--color-text-primary",
  "--ink-soft": "--color-text-secondary",
  "--muted-foreground": "--color-text-tertiary",
  "--border": "--color-border-primary",
  "--font-body": "--font-sans",
  "--font-code": "--font-mono",
};

function mapHostTokens(ctx: McpUiHostContext | undefined): void {
  const vars = ctx?.styles?.variables as Record<string, string | undefined> | undefined;
  if (!vars) return;
  const root = document.documentElement;
  for (const [token, host] of Object.entries(TOKEN_MAP)) {
    if (vars[host]) root.style.setProperty(token, `var(${host})`);
  }
}

export function structured<T>(result: CallToolResult | undefined, accept: (p: unknown) => p is T): T | null {
  if (!result || result.isError) return null;
  const payload = result.structuredContent;
  return accept(payload) ? payload : null;
}

function errorText(result: CallToolResult): string | null {
  if (!result.isError) return null;
  const first = result.content?.find((c) => c.type === "text");
  return first && "text" in first ? first.text : "The tool call failed.";
}

interface ViewOptions<T> {
  name: string;
  accept: (payload: unknown) => payload is T;
  /** Fetch the current state from the server; the tool result may be old (a reloaded chat). */
  refresh: (app: App, data: T, toolArgs: Args) => Promise<T | null>;
  /** Display modes the view can render. The host may offer fewer. */
  displayModes?: McpUiDisplayMode[];
}

export interface View<T> {
  state: ViewState<T>;
  app: App | null;
  setData: (data: T) => void;
  /** Re-read current state from the server. */
  reload: () => Promise<void>;
  /** The mode the host shows the view in now. */
  displayMode: McpUiDisplayMode;
  /** Modes that both the host and the view support. */
  modes: McpUiDisplayMode[];
  /** Ask the host for a mode. The host answers with the mode it set. */
  requestMode: (mode: McpUiDisplayMode) => Promise<void>;
}

export function useVectorView<T>({ name, accept, refresh, displayModes = ["inline"] }: ViewOptions<T>): View<T> {
  const [state, setState] = useState<ViewState<T>>({ phase: "waiting" });
  const [ctx, setCtx] = useState<McpUiHostContext | undefined>();
  const toolArgs = useRef<Args>({});
  const latest = useRef<T | null>(null);

  const { app } = useApp({
    appInfo: { name: `vector-${name}`, version: "0.1.0" },
    capabilities: { availableDisplayModes: displayModes },
    onAppCreated: (created) => {
      created.ontoolinput = (params) => {
        toolArgs.current = (params.arguments ?? {}) as Args;
      };
      created.ontoolresult = (result) => {
        const failed = errorText(result);
        if (failed) return setState({ phase: "error", message: failed });
        const data = structured(result, accept);
        if (!data) return setState({ phase: "error", message: "The result has nothing to show." });
        latest.current = data;
        setState({ phase: "ready", data });
        void refresh(created, data, toolArgs.current).then((fresh) => {
          if (fresh) {
            latest.current = fresh;
            setState({ phase: "ready", data: fresh });
          }
        });
      };
      created.ontoolcancelled = () => setState({ phase: "cancelled" });
      // The App merges each change into its full context; read that, not the change.
      created.onhostcontextchanged = () => {
        const full = created.getHostContext();
        mapHostTokens(full);
        setCtx(full ? { ...full } : undefined);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());
  useEffect(() => {
    const full = app?.getHostContext();
    mapHostTokens(full);
    setCtx(full ? { ...full } : undefined);
  }, [app]);
  useLinksThroughHost(app);

  const setData = (data: T) => {
    latest.current = data;
    setState({ phase: "ready", data });
  };

  const reload = async () => {
    if (!app || !latest.current) return;
    const fresh = await refresh(app, latest.current, toolArgs.current).catch(() => null);
    if (fresh) setData(fresh);
  };

  const displayMode = ctx?.displayMode ?? "inline";
  const modes = displayModes.filter((m) => ctx?.availableDisplayModes?.includes(m));

  const requestMode = async (mode: McpUiDisplayMode) => {
    if (!app) return;
    const result = await app.requestDisplayMode({ mode });
    // Use the mode the host set; it can differ from the request.
    setCtx((c) => ({ ...c, displayMode: result.mode }));
  };

  return { state, app, setData, reload, displayMode, modes, requestMode };
}

/** Sandboxed frames often cannot open windows; ask the host to open links. */
function useLinksThroughHost(app: App | null): void {
  useEffect(() => {
    if (!app) return;
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || !/^https?:/.test(anchor.href)) return;
      event.preventDefault();
      void app.openLink({ url: anchor.href });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [app]);
}

export function hasItem(payload: unknown): payload is { item: VectorItem } {
  return !!payload && typeof payload === "object" && "item" in payload && !!payload.item;
}

export function hasItems(payload: unknown): payload is { items: VectorItem[] } {
  return !!payload && typeof payload === "object" && "items" in payload && Array.isArray(payload.items);
}

export async function fetchItem(app: App, itemId: string): Promise<VectorItem | null> {
  const result = await app.callServerTool({ name: "get_item", arguments: { itemId } });
  return structured(result, hasItem)?.item ?? null;
}

/**
 * Send an action through the host and return the item in its new state.
 * On failure (most often a stale revision) it returns the current item so the
 * view can show what changed, then throws.
 */
export async function act(
  app: App,
  item: VectorItem,
  intent: ActionIntent,
  note: string | undefined,
  onStale: (current: VectorItem) => void,
): Promise<VectorItem> {
  const call =
    intent.type === "resolve"
      ? {
          name: "resolve_decision",
          arguments: {
            itemId: item.id,
            action: intent.action,
            optionIds: intent.optionIds,
            answer: intent.answer,
            note,
            expectedRevision: item.revision,
          },
        }
      : { name: "update_item", arguments: { itemId: item.id, status: intent.status, reason: intent.reason, note } };
  // Vector reports a stale revision as a JSON-RPC error, which the host passes back as a rejection.
  const result = await app.callServerTool(call).catch(() => undefined);
  const next = structured(result, hasItem)?.item;
  if (next) return next;
  const current = await fetchItem(app, item.id).catch(() => null);
  if (current && current.revision !== item.revision) {
    onStale(current);
    throw new Error("This changed while you were looking. Check it again.");
  }
  throw new Error("The action was not saved. Try again.");
}
