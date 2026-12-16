import type { ItemDetail, VectorItem } from "@vector/shared";
import { useRef, useState } from "react";
import { actionsFor, type ItemAction } from "../lib/actions.ts";
import { timeAgo } from "../lib/format.ts";
import { describeOrigin, outcomeLabel, priority } from "../lib/items.ts";
import { Context } from "./Context.tsx";

const TONE_CLASS: Record<ItemAction["tone"], string> = {
  primary: "btn btn-primary",
  neutral: "btn btn-neutral",
  danger: "btn btn-danger",
  quiet: "btn btn-quiet",
};

interface ItemCardProps {
  item: VectorItem | ItemDetail;
  onAct: (item: VectorItem, action: ItemAction, note?: string) => Promise<void>;
  compact?: boolean;
}

/**
 * One item, shown in three levels:
 * the question and its answers, then "More context", then "Technical details".
 * Callers pass key={item.id} so local state resets per item.
 */
export function ItemCard({ item, onAct, compact = false }: ItemCardProps) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const actions = actionsFor(item);
  const prio = priority(item.severity);
  const latest = "latestResolution" in item ? item.latestResolution : null;

  // Guard against a double-click landing on the next item's buttons.
  const mountedAt = useRef(Date.now());

  const run = async (action: ItemAction) => {
    if (Date.now() - mountedAt.current < 400) return;
    setBusy(true);
    setError(null);
    try {
      await onAct(item, action, note.trim() || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action was not saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="settle" aria-labelledby={`title-${item.id}`}>
      {prio && (
        <p className={`mb-2 text-sm font-medium ${prio.urgent ? "text-urgent" : "text-muted"}`}>
          {prio.text}
        </p>
      )}
      <h1
        id={`title-${item.id}`}
        className={`font-display font-semibold tracking-tight text-balance text-ink ${
          compact ? "text-lg leading-snug" : "text-[1.75rem] leading-[1.2]"
        }`}
      >
        {item.title}
      </h1>
      <p className={`max-w-[62ch] text-ink-soft ${compact ? "mt-2" : "mt-4 text-base"}`}>
        {item.summary}
      </p>
      <p className="mt-3 text-sm text-muted">{describeOrigin(item)}</p>

      {actions.length > 0 ? (
        <div className={compact ? "mt-5" : "mt-8"}>
          <div className="flex flex-wrap items-center gap-2">
            {actions.map((action, i) => (
              <button
                key={action.id}
                type="button"
                data-action-index={i}
                disabled={busy}
                onClick={() => void run(action)}
                className={TONE_CLASS[action.tone]}
              >
                {action.label}
              </button>
            ))}
            {!noteOpen && (
              <button
                type="button"
                data-note-toggle
                onClick={() => setNoteOpen(true)}
                className="btn btn-quiet"
              >
                Add a note
              </button>
            )}
          </div>

          {noteOpen && (
            <label className="mt-4 block max-w-[62ch]">
              <span className="text-sm text-muted">
                Note for the agent. It is sent with your answer, word for word.
              </span>
              <textarea
                autoFocus
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") (e.target as HTMLElement).blur();
                }}
                className="mt-2 block w-full resize-y rounded-xl border border-line bg-surface px-3.5 py-2.5 text-ink placeholder:text-muted focus:border-accent focus:outline-none"
              />
            </label>
          )}

          {error && (
            <p role="alert" className="mt-4 text-sm text-urgent">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className={compact ? "mt-5" : "mt-8"}>
          <p className="text-ink">
            {outcomeLabel(item.status)}
            {latest ? ` ${timeAgo(latest.createdAt)}` : ""}
.
          </p>
          {latest?.note && (
            <blockquote className="mt-2 max-w-[62ch] border-l border-line pl-4 text-ink-soft">
              {latest.note}
            </blockquote>
          )}
        </div>
      )}

      <Context item={item} />
    </article>
  );
}
