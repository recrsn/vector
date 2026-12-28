import type {
  ItemDetail,
  ItemKind,
  Resolution,
  Scout,
  ScoutChart,
  ScoutDetail,
  ScoutPulse,
  ScoutsOverview,
  ScoutWatchesView,
  ScoutNotebookRevision,
  ScoutRun,
  ScoutRunDetail,
  ScoutSetupContext,
  ScoutThread,
  Task,
  TaskDetail,
  UpdateTaskInput,
  VectorItem,
} from "@vector/shared";
import type { ActionIntent } from "@vector/ui/lib/actions.ts";

export interface LedgerEntry extends Resolution {
  itemTitle: string;
  itemKind: ItemKind;
  itemCategory: string;
  itemSource: string | null;
  /** Labels of the chosen options. */
  choices: string[];
}

async function readError(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    details?: { formErrors?: string[]; fieldErrors?: Record<string, string[]> };
  };
  // Validation errors name each field that failed.
  const fields = Object.entries(body.details?.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v.join(", ")}`);
  const details = [...(body.details?.formErrors ?? []), ...fields];
  return new Error(details.length ? `${body.error ?? fallback} ${details.join("; ")}` : (body.error ?? fallback));
}

export async function fetchItems(params: { kind?: ItemKind; status?: string; limit?: number }): Promise<VectorItem[]> {
  const qs = new URLSearchParams({ limit: String(params.limit ?? 200) });
  if (params.kind) qs.set("kind", params.kind);
  if (params.status) qs.set("status", params.status);
  const res = await fetch(`/api/items?${qs.toString()}`);
  if (!res.ok) throw await readError(res, "Could not load items.");
  const data = (await res.json()) as { items: VectorItem[] };
  return data.items;
}

export async function fetchItemDetail(id: string): Promise<ItemDetail> {
  const res = await fetch(`/api/items/${encodeURIComponent(id)}`);
  if (!res.ok) throw await readError(res, "Could not load this item.");
  const data = (await res.json()) as { item: ItemDetail };
  return data.item;
}

export async function fetchLedger(limit = 200): Promise<LedgerEntry[]> {
  const res = await fetch(`/api/ledger?limit=${limit}`);
  if (!res.ok) throw await readError(res, "Could not load history.");
  const data = (await res.json()) as { entries: LedgerEntry[] };
  return data.entries;
}

/**
 * Everything the UI lists: each active status fetched on its own, so newer
 * closed items can never push an open one out of the result.
 */
export async function fetchActiveItems(): Promise<VectorItem[]> {
  const lists = await Promise.all([
    fetchItems({ kind: "decision", status: "pending" }),
    fetchItems({ kind: "decision", status: "held" }),
    fetchItems({ kind: "alert", status: "firing" }),
    fetchItems({ kind: "alert", status: "acknowledged" }),
    fetchItems({ kind: "update" }),
  ]);
  const byId = new Map<string, VectorItem>();
  for (const item of lists.flat()) byId.set(item.id, item);
  return [...byId.values()];
}

/** Send one action for an item. Returns the item in its new state. */
export async function act(
  item: VectorItem,
  intent: ActionIntent,
  note?: string,
): Promise<VectorItem> {
  const id = encodeURIComponent(item.id);
  const res =
    intent.type === "resolve"
      ? await fetch(`/api/items/${id}/resolve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: intent.action,
            optionIds: intent.optionIds,
            answer: intent.answer,
            note,
            expectedRevision: item.revision,
          }),
        })
      : await fetch(`/api/items/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: intent.status, reason: intent.reason, note }),
        });
  if (!res.ok) throw await readError(res, "The action was not saved.");
  const data = (await res.json()) as { item: VectorItem };
  return data.item;
}

// ---------- requests ----------

async function send<T>(method: string, path: string, body?: unknown, fallback = "The request failed."): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await readError(res, fallback);
  return (await res.json()) as T;
}

// ---------- tasks ----------

export async function fetchTasks(): Promise<Task[]> {
  // The server lists open tasks first, so the limit only cuts old closed ones.
  return (await send<{ tasks: Task[] }>("GET", "/api/tasks?limit=500", undefined, "Could not load tasks.")).tasks;
}

export async function fetchTask(id: string): Promise<TaskDetail> {
  return (await send<{ task: TaskDetail }>("GET", `/api/tasks/${encodeURIComponent(id)}`, undefined, "Could not load this task.")).task;
}

export async function updateTask(id: string, patch: UpdateTaskInput): Promise<void> {
  await send("PATCH", `/api/tasks/${encodeURIComponent(id)}`, patch, "The task was not saved.");
}

// ---------- scouts ----------

const scoutPath = (id: string) => `/api/scouts/${encodeURIComponent(id)}`;

export async function fetchScouts(): Promise<Scout[]> {
  return (await send<{ scouts: Scout[] }>("GET", "/api/scouts", undefined, "Could not load scouts.")).scouts;
}

/** The viewer's zone in minutes east of UTC, so history days break at local midnight. */
const tz = () => -new Date().getTimezoneOffset();

export async function fetchScoutsOverview(): Promise<ScoutsOverview> {
  return send<ScoutsOverview>("GET", `/api/scouts/_overview?tz=${tz()}`, undefined, "Could not load the scouts overview.");
}

export async function fetchScoutPulse(id: string): Promise<{ pulse: ScoutPulse; needsYou: VectorItem[] }> {
  return send("GET", `${scoutPath(id)}/pulse?tz=${tz()}`, undefined, "Could not load the scout's history.");
}

/** Charts for the Signals section, and for the signals the notebook names. */
export async function fetchScoutCharts(id: string): Promise<{ charts: ScoutChart[]; notebook: ScoutChart[] }> {
  return send<{ charts: ScoutChart[]; notebook: ScoutChart[] }>("GET", `${scoutPath(id)}/charts`, undefined, "Could not load the charts.");
}

export async function fetchScout(id: string): Promise<ScoutDetail> {
  return (await send<{ scout: ScoutDetail }>("GET", scoutPath(id), undefined, "Could not load this scout.")).scout;
}

export async function fetchScoutWatches(id: string): Promise<ScoutWatchesView> {
  return send<ScoutWatchesView>("GET", `${scoutPath(id)}/watches`, undefined, "Could not load the watches.");
}

export async function createScout(input: Record<string, unknown>): Promise<Scout> {
  return (await send<{ scout: Scout }>("POST", "/api/scouts", input, "The scout was not saved.")).scout;
}

export async function updateScout(id: string, patch: Record<string, unknown>): Promise<Scout> {
  return (await send<{ scout: Scout }>("PATCH", scoutPath(id), patch, "The scout was not saved.")).scout;
}

export async function deleteScout(id: string): Promise<void> {
  await send("DELETE", scoutPath(id), undefined, "The scout was not deleted.");
}

export async function runScoutNow(id: string): Promise<{ run: ScoutRun | null; coalesced: boolean }> {
  return send("POST", `${scoutPath(id)}/run`, undefined, "The run did not start.");
}

export async function cancelScoutRun(id: string, runId: string): Promise<void> {
  await send("POST", `${scoutPath(id)}/runs/${encodeURIComponent(runId)}/cancel`, undefined, "The run was not cancelled.");
}

export async function fetchScoutRun(id: string, runId: string): Promise<ScoutRunDetail> {
  return (await send<{ run: ScoutRunDetail }>("GET", `${scoutPath(id)}/runs/${encodeURIComponent(runId)}`, undefined, "Could not load this run.")).run;
}

export async function saveScoutNotebook(id: string, bodyMd: string): Promise<void> {
  await send("PUT", `${scoutPath(id)}/notebook`, { bodyMd }, "The notebook was not saved.");
}

export async function fetchNotebookRevision(id: string, revision: number): Promise<ScoutNotebookRevision> {
  return (await send<{ revision: ScoutNotebookRevision }>("GET", `${scoutPath(id)}/notebook/revisions/${revision}`, undefined, "Could not load this revision.")).revision;
}

export async function createScoutThread(scoutId?: string): Promise<ScoutThread> {
  return (await send<{ thread: ScoutThread }>("POST", "/api/scout-threads", scoutId ? { scoutId } : {}, "Could not start a setup thread.")).thread;
}

export async function fetchScoutThread(id: string): Promise<ScoutThread> {
  return (await send<{ thread: ScoutThread }>("GET", `/api/scout-threads/${encodeURIComponent(id)}`, undefined, "Could not load the setup thread.")).thread;
}

/** The scout's latest setup thread, or null. */
export async function fetchLatestScoutThread(scout: string): Promise<ScoutThread | null> {
  return (
    await send<{ thread: ScoutThread | null }>("GET", `/api/scout-threads?scout=${encodeURIComponent(scout)}`, undefined, "Could not load the setup thread.")
  ).thread;
}

export async function sendScoutThreadMessage(id: string, message: string): Promise<ScoutThread> {
  return (await send<{ thread: ScoutThread }>("POST", `/api/scout-threads/${encodeURIComponent(id)}/messages`, { message }, "The message was not sent.")).thread;
}

export async function stopScoutThread(id: string): Promise<void> {
  await send("POST", `/api/scout-threads/${encodeURIComponent(id)}/cancel`, {}, "Could not stop the agent.");
}

export async function fetchSetupContext(): Promise<ScoutSetupContext> {
  return (await send<{ context: ScoutSetupContext }>("GET", "/api/scout-threads/context", undefined, "Could not look at this machine.")).context;
}
