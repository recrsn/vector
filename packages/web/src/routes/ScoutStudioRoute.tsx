import type { Scout, ScoutSetupContext, ScoutThread } from "@vector/shared";
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import {
  createScoutThread,
  fetchLatestScoutThread,
  fetchScout,
  fetchScoutThread,
  fetchSetupContext,
  sendScoutThreadMessage,
  stopScoutThread,
  updateScout,
} from "../api.ts";
import { useApp } from "../app-context.ts";
import { BackBar } from "../views/Inbox.tsx";
import { ScoutDock } from "../views/ScoutCard.tsx";
import { ScoutHero } from "../views/ScoutHero.tsx";
import { ScoutConversation } from "../views/ScoutThread.tsx";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * `/scouts/new` and `/scouts/:name/setup`: build a scout by talking with
 * Claude. A new scout opens on one question. Once the conversation starts,
 * it fills the page and the scout takes shape in a card beside it. The
 * thread lives in `?thread=` until Claude saves the scout; then the page
 * moves to that scout's setup page with the same thread.
 */
export function ScoutStudioRoute() {
  const { name } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { scoutReloads, threadReloads } = useApp();
  const [scout, setScout] = useState<Scout | null>(null);
  const [thread, setThread] = useState<ScoutThread | null>(null);
  const [threadLoaded, setThreadLoaded] = useState(false);
  const [context, setContext] = useState<ScoutSetupContext | null>(null);
  const threadId = name ? thread?.id : params.get("thread");
  const scoutId = thread?.scoutId ?? null;

  useEffect(() => {
    if (name) return;
    fetchSetupContext()
      .then(setContext)
      .catch(() => {});
  }, [name]);

  // The scout: by name on its setup page, or once Claude has saved it.
  useEffect(() => {
    const ref = name ?? scoutId;
    if (!ref) {
      setScout(null);
      return;
    }
    let cancelled = false;
    fetchScout(ref)
      .then((d) => {
        if (!cancelled) setScout(d);
      })
      .catch(() => {
        if (!cancelled && name) navigate("/scouts", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [name, scoutId, scoutReloads, navigate]);

  useEffect(() => {
    let cancelled = false;
    const load = threadId ? fetchScoutThread(threadId) : name ? fetchLatestScoutThread(name) : Promise.resolve(null);
    load
      .then((t) => {
        if (cancelled) return;
        setThread(t);
        setThreadLoaded(true);
      })
      .catch(() => setThreadLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [name, threadId, threadReloads]);

  // Claude saved the scout: carry on with the same thread on its setup page.
  useEffect(() => {
    if (!name && thread?.scoutName) navigate(`/scouts/${thread.scoutName}/setup`, { replace: true });
  }, [name, thread?.scoutName, navigate]);

  const send = async (text: string) => {
    try {
      let id = thread?.id;
      if (!id) {
        id = (await createScoutThread(scout?.id)).id;
        if (!name) setParams({ thread: id }, { replace: true });
      }
      setThread(await sendScoutThreadMessage(id, text));
    } catch (err) {
      toast.error(message(err));
      throw err;
    }
  };

  const turnOn = async () => {
    if (!scout) return;
    try {
      await updateScout(scout.id, { enabled: true });
      toast.success(`${scout.title} is on.`);
      navigate(`/scouts/${scout.name}`);
    } catch (err) {
      toast.error(message(err));
    }
  };

  if (name && !scout) return null;
  if ((threadId || name) && !threadLoaded) return null;

  const back = <BackBar label={scout ? scout.title : "Scouts"} onBack={() => navigate(scout ? `/scouts/${scout.name}` : "/scouts")} />;

  if (!thread || thread.messages.length === 0) {
    if (!name) {
      return (
        <>
          {back}
          <ScoutHero context={context} onStart={send} />
        </>
      );
    }
  }

  return (
    <div className="grid gap-4">
      {back}
      <div className="mx-auto w-full max-w-3xl">
          <ScoutConversation
            thread={thread}
            placeholder={scout ? "Ask for a change, or say what is missing" : "Reply to Claude"}
            empty={
              <div className="grid gap-2 pt-[10vh]">
                <p className="font-heading text-2xl font-semibold tracking-tight">What should change?</p>
                <p className="text-sm text-muted-foreground">
                  Claude can tighten thresholds, change when it runs, add a check, or run a test and explain what it found.
                </p>
              </div>
            }
            dock={<ScoutDock scout={scout} onTurnOn={turnOn} />}
            onSend={send}
            onStop={async () => {
              if (thread) await stopScoutThread(thread.id).catch((err) => toast.error(message(err)));
            }}
          />
      </div>
    </div>
  );
}
