import type { Scout, ScoutThread } from "@vector/shared";
import { Button } from "@vector/ui/components/ui/button";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { createScoutThread, fetchLatestScoutThread, sendScoutThreadMessage, stopScoutThread } from "../api.ts";
import { useApp } from "../app-context.ts";
import { ScoutConversation } from "./ScoutThread.tsx";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * A message box floating at the bottom of the scout page that talks to the
 * thread that set the scout up. Claude reads the scout's latest state and timeline to answer.
 * Only this visit's messages show here; the full thread has its own page.
 */
export function ScoutChat({ scout }: { scout: Scout }) {
  const { threadReloads } = useApp();
  const [thread, setThread] = useState<ScoutThread | null>(null);
  const [since, setSince] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchLatestScoutThread(scout.name)
      .then((t) => {
        if (cancelled) return;
        setThread(t);
        // Hide what came before this visit; keep the cut once set.
        setSince((s) => s ?? t?.messages.at(-1)?.seq ?? 0);
      })
      .catch(() => setSince((s) => s ?? 0));
    return () => {
      cancelled = true;
    };
  }, [scout.name, threadReloads]);

  if (since === null) return null;

  const send = async (text: string) => {
    try {
      const id = thread?.id ?? (await createScoutThread(scout.id)).id;
      setThread(await sendScoutThreadMessage(id, text));
    } catch (err) {
      toast.error(message(err));
      throw err;
    }
  };

  const last = thread?.messages.at(-1)?.seq ?? 0;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 bg-gradient-to-t from-background via-background/70 to-transparent px-[max(1rem,env(safe-area-inset-left))] pt-12 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div className="pointer-events-auto mx-auto w-full max-w-3xl">
        <ScoutConversation
          floating
          since={since}
          thread={thread}
          placeholder="Ask Claude why it alerted, what changed, or what to change"
          panelHeader={
            <div className="flex items-center gap-2 border-b px-4 py-2">
              <span className="text-sm font-medium">Claude</span>
              {thread && thread.costUsd > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">${thread.costUsd.toFixed(2)} so far</span>
              )}
              <Link
                to={`/scouts/${scout.name}/setup`}
                className="ml-auto text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                Full conversation
              </Link>
              {thread?.status !== "running" && (
                <Button size="icon-xs" variant="ghost" aria-label="Hide the replies" onClick={() => setSince(last)}>
                  <ChevronDown />
                </Button>
              )}
            </div>
          }
          onSend={send}
          onStop={async () => {
            if (thread) await stopScoutThread(thread.id).catch((err) => toast.error(message(err)));
          }}
        />
      </div>
    </div>
  );
}
