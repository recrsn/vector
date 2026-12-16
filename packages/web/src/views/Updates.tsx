import type { VectorItem } from "@vector/shared";
import { useState } from "react";
import { Context } from "@vector/ui/components/Context.tsx";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { actionsFor } from "@vector/ui/lib/actions.ts";
import { timeAgo } from "@vector/ui/lib/format.ts";

interface UpdatesProps {
  updates: VectorItem[];
  openId: string | null;
  onToggle: (id: string | null) => void;
  onAct: (item: VectorItem, action: ItemAction) => Promise<void>;
}

function UpdateRow({
  item,
  open,
  onToggle,
  onAct,
}: {
  item: VectorItem;
  open: boolean;
  onToggle: () => void;
  onAct: (item: VectorItem, action: ItemAction) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const archived = item.status === "archived";

  return (
    <li className="border-b border-line last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-baseline gap-4 py-4 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className={`block ${archived ? "text-muted" : "text-ink"}`}>{item.title}</span>
          {!open && <span className="mt-0.5 block truncate text-sm text-muted">{item.summary}</span>}
        </span>
        <span className="shrink-0 text-sm text-muted tabular-nums" title={item.updatedAt}>
          {timeAgo(item.updatedAt)}
        </span>
      </button>

      {open && (
        <div className="settle pb-6">
          <p className="max-w-[62ch] text-ink-soft">{item.summary}</p>
          {item.source && <p className="mt-2 text-sm text-muted">From {item.source}.</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            {actionsFor(item).map((action) => (
              <button
                key={action.id}
                type="button"
                disabled={busy}
                className="btn btn-neutral"
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await onAct(item, action);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "The action was not saved.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {action.label}
              </button>
            ))}
          </div>
          {error && (
            <p role="alert" className="mt-3 text-sm text-urgent">
              {error}
            </p>
          )}
          <Context item={item} />
        </div>
      )}
    </li>
  );
}

export function Updates({ updates, openId, onToggle, onAct }: UpdatesProps) {
  const [showArchived, setShowArchived] = useState(false);
  const open = updates.filter((u) => u.status === "open");
  const archived = updates.filter((u) => u.status !== "open");
  const shown = showArchived ? [...open, ...archived] : open;

  return (
    <div className="settle">
      <h1 className="font-display text-[1.75rem] leading-tight font-semibold tracking-tight">Updates</h1>
      <p className="mt-2 text-ink-soft">Progress your agents shared. Nothing here needs an answer.</p>

      {shown.length === 0 ? (
        <p className="mt-10 text-muted">No new updates.</p>
      ) : (
        <ul className="mt-8">
          {shown.map((item) => (
            <UpdateRow
              key={item.id}
              item={item}
              open={openId === item.id}
              onToggle={() => onToggle(openId === item.id ? null : item.id)}
              onAct={onAct}
            />
          ))}
        </ul>
      )}

      {archived.length > 0 && (
        <button
          type="button"
          onClick={() => setShowArchived((v) => !v)}
          className="link-quiet mt-6 text-sm"
        >
          {showArchived ? "Hide archived" : `Show archived (${archived.length})`}
        </button>
      )}
    </div>
  );
}
