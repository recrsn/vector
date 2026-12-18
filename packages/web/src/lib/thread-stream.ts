import { useEffect, useState } from "react";

/** The window event App re-dispatches each `thread.stream` SSE message as. */
export const THREAD_STREAM_EVENT = "vector:thread-stream";

type StreamEvent = { kind: "text"; text: string } | { kind: "tool"; name: string } | { kind: "reset" };

/**
 * The reply the agent is writing right now and the tool it is using, for
 * one thread. Clears when the finished message is stored (`version` bumps).
 */
export function useThreadStream(threadId: string | null | undefined, version: number): { text: string; tool: string | null } {
  const [live, setLive] = useState<{ text: string; tool: string | null }>({ text: "", tool: null });
  useEffect(() => setLive({ text: "", tool: null }), [threadId, version]);
  useEffect(() => {
    if (!threadId) return;
    const onEvent = (e: Event) => {
      const { threadId: id, event } = (e as CustomEvent<{ threadId: string; event: StreamEvent }>).detail;
      if (id !== threadId) return;
      setLive((cur) =>
        event.kind === "reset"
          ? { text: "", tool: null }
          : event.kind === "text"
            ? { text: cur.text + event.text, tool: null }
            : { text: cur.text, tool: event.name },
      );
    };
    window.addEventListener(THREAD_STREAM_EVENT, onEvent);
    return () => window.removeEventListener(THREAD_STREAM_EVENT, onEvent);
  }, [threadId]);
  return live;
}
