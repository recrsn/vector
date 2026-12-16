import type { ViewState } from "./host.ts";

/** Quiet one-line state while there is nothing to show. */
export function Status({ state }: { state: Exclude<ViewState<unknown>, { phase: "ready" }> }) {
  const text =
    state.phase === "waiting"
      ? "Loading…"
      : state.phase === "cancelled"
        ? "The request was cancelled."
        : state.message;
  return <p className="p-5 text-sm text-muted-foreground">{text}</p>;
}
