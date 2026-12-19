import type { Scout, ScoutThread } from "@vector/shared";
import { Button } from "@vector/ui/components/ui/button";
import { ChevronDown, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { createScoutThread, fetchLatestScoutThread, sendScoutThreadMessage, stopScoutThread } from "../api.ts";
import { useApp } from "../app-context.ts";
import { ScoutConversation } from "./ScoutThread.tsx";

/** The person's choice to fold the box, kept across scouts and visits. */
const FOLDED_KEY = "vector.scoutChat.folded";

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
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED_KEY) === "1");
  const fold = (next: boolean) => {
    setFolded(next);
    localStorage.setItem(FOLDED_KEY, next ? "1" : "0");
  };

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
  if (folded) {
    return (
      <Button
        size="icon-lg"
        variant="outline"
        aria-label="Ask Claude about this scout"
        title="Ask Claude about this scout"
        className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 size-12 rounded-full bg-popover shadow-lg"
        onClick={() => fold(false)}
      >
        <MessageCircle />
      </Button>
    );
  }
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
          onMinimize={() => fold(true)}
          onStop={async () => {
            if (thread) await stopScoutThread(thread.id).catch((err) => toast.error(message(err)));
          }}
        />
      </div>
    </div>
  );
}
