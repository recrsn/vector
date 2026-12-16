import type { ItemDetail, ItemKind, Resolution, VectorItem } from "@vector/shared";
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
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return new Error(body.error ?? fallback);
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
          body: JSON.stringify({ status: intent.status, note }),
        });
  if (!res.ok) throw await readError(res, "The action was not saved.");
  const data = (await res.json()) as { item: VectorItem };
  return data.item;
}
