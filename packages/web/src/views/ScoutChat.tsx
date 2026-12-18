import type { Scout, ScoutThread } from "@vector/shared";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { createScoutThread, fetchLatestScoutThread, sendScoutThreadMessage, stopScoutThread } from "../api.ts";
import { useApp } from "../app-context.ts";
import { ScoutConversation } from "./ScoutThread.tsx";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * A message box under the notebook that talks to the thread that set the
 * scout up. Claude reads the scout's latest state and timeline to answer.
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

  return (
    <section className="grid gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">Ask Claude</h3>
        {thread && thread.messages.length > 0 && (
          <Link to={`/scouts/${scout.name}/setup`} className="text-xs text-muted-foreground hover:text-foreground hover:underline">
            Full conversation
          </Link>
        )}
      </div>
      <ScoutConversation
        inline
        since={since}
        thread={thread}
        placeholder="Why did it alert? Make it quieter at night. Check one more thing."
        onSend={send}
        onStop={async () => {
          if (thread) await stopScoutThread(thread.id).catch((err) => toast.error(message(err)));
        }}
      />
    </section>
  );
}
