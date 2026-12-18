import type { Scout, ScoutThread } from "@vector/shared";
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import {
  createScout,
  createScoutThread,
  fetchLatestScoutThread,
  fetchScout,
  fetchScoutThread,
  sendScoutThreadMessage,
  stopScoutThread,
  updateScout,
} from "../api.ts";
import { useApp } from "../app-context.ts";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar } from "../views/Inbox.tsx";
import { ScoutForm } from "../views/ScoutForm.tsx";
import { ScoutThreadPanel } from "../views/ScoutThread.tsx";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * `/scouts/new` and `/scouts/:name/edit`: the form beside a setup thread
 * with the authoring agent. A new scout's thread lives in `?thread=` until
 * the agent creates the scout; then the page moves to the edit page.
 */
export function ScoutFormRoute() {
  const { name } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { scoutReloads, threadReloads } = useApp();
  const [scout, setScout] = useState<Scout | null>(null);
  const [thread, setThread] = useState<ScoutThread | null>(null);
  const threadId = name ? thread?.id : params.get("thread");
  const back = name ? `/scouts/${name}` : "/scouts";

  useEffect(() => {
    if (!name) return;
    let cancelled = false;
    fetchScout(name)
      .then((d) => {
        if (!cancelled) setScout(d);
      })
      .catch(() => {
        if (!cancelled) navigate("/scouts", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [name, scoutReloads, navigate]);

  useEffect(() => {
    let cancelled = false;
    const load = threadId ? fetchScoutThread(threadId) : name ? fetchLatestScoutThread(name) : Promise.resolve(null);
    load
      .then((t) => {
        if (!cancelled) setThread(t);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [name, threadId, threadReloads]);

  // The agent created the scout: carry on with the same thread on its edit page.
  useEffect(() => {
    if (!name && thread?.scoutName) navigate(`/scouts/${thread.scoutName}/edit`, { replace: true });
  }, [name, thread?.scoutName, navigate]);

  const send = async (text: string) => {
    try {
      let id = thread?.id;
      if (!id) {
        const created = await createScoutThread(scout?.id);
        id = created.id;
        if (!name) setParams({ thread: id }, { replace: true });
      }
      setThread(await sendScoutThreadMessage(id, text));
    } catch (err) {
      toast.error(message(err));
      throw err;
    }
  };

  if (name && !scout) return null;
  return (
    <div className="grid gap-5">
      <BackBar label={scout ? scout.title : "Scouts"} onBack={() => navigate(back)} />
      <PageHeader title={scout ? `Edit ${scout.title}` : "New scout"} />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)]">
        <div className="order-2 lg:order-1">
          <ScoutForm
            key={scout?.id ?? "new"}
            scout={scout}
            onCancel={() => navigate(back)}
            onSave={async (body) => {
              if (scout) {
                await updateScout(scout.id, body);
                toast.success("Scout saved.");
                navigate(`/scouts/${scout.name}`);
              } else {
                const created = await createScout(body);
                toast.success(`${created.title} is ready.`);
                navigate(`/scouts/${created.name}`);
              }
            }}
          />
        </div>
        <div className="order-1 lg:sticky lg:top-4 lg:order-2 lg:h-[calc(100dvh-7rem)]">
          <ScoutThreadPanel
            thread={thread}
            editing={scout !== null}
            onSend={send}
            onStop={async () => {
              if (!thread) return;
              await stopScoutThread(thread.id).catch((err) => toast.error(message(err)));
            }}
          />
        </div>
      </div>
    </div>
  );
}
