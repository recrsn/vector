import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { fetchLedger, type LedgerEntry } from "../api.ts";
import { itemPath } from "@vector/ui/lib/items.ts";
import { useApp } from "../app-context.ts";
import { History } from "../views/History.tsx";
import { Updates } from "../views/Updates.tsx";

/** `/updates` and `/updates/:itemId`, where the id names the open update. */
export function UpdatesRoute() {
  const { itemId } = useParams();
  const navigate = useNavigate();
  const { updates, act } = useApp();
  return (
    <div className="max-w-[48rem]">
      <Updates
        updates={updates}
        openId={itemId ?? null}
        onToggle={(id) => navigate(id ? `/updates/${id}` : "/updates", { replace: true, preventScrollReset: true })}
        onAct={async (item, action) => {
          await act(item, action);
        }}
      />
    </div>
  );
}

/** `/history`: every answer and status change, refreshed on live reloads. */
export function HistoryRoute() {
  const navigate = useNavigate();
  const { reloads } = useApp();
  const [entries, setEntries] = useState<LedgerEntry[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetchLedger()
      .then((next) => {
        if (!cancelled) setEntries(next);
      })
      .catch(() => {
        // Keep the last good list; the connection notice covers outages.
      });
    return () => {
      cancelled = true;
    };
  }, [reloads]);

  return (
    <div className="max-w-[48rem]">
      <History
        entries={entries}
        onOpen={(id) => {
          const entry = entries.find((e) => e.itemId === id);
          navigate(entry ? itemPath({ id, kind: entry.itemKind }) : `/items/${id}`);
        }}
      />
    </div>
  );
}
