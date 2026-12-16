import type { ItemDetail, VectorItem } from "@vector/shared";
import { useState } from "react";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { priority } from "@vector/ui/lib/items.ts";

const NEXT_UP_VISIBLE = 3;

export interface Done {
  label: string;
  title: string;
  at: number;
}

interface InboxProps {
  queue: VectorItem[];
  held: VectorItem[];
  focus: VectorItem | ItemDetail | null;
  /** The item on screen is answered or closed, here or elsewhere. */
  closed: boolean;
  done: Done | null;
  onSelect: (id: string) => void;
  onBack: () => void;
  onAct: (item: VectorItem, action: ItemAction, note?: string) => Promise<void>;
}

function ItemRow({ item, onSelect }: { item: VectorItem; onSelect: (id: string) => void }) {
  const prio = priority(item.severity);
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(item.id)}
        className="group flex w-full items-baseline gap-3 rounded-lg py-2 text-left"
      >
        <span className="min-w-0 flex-1 truncate text-ink-soft group-hover:text-ink">
          {item.title}
        </span>
        {prio?.urgent && <span className="shrink-0 text-sm text-urgent">{prio.text}</span>}
      </button>
    </li>
  );
}

export function Inbox({ queue, held, focus, closed, done, onSelect, onBack, onAct }: InboxProps) {
  const [showAll, setShowAll] = useState(false);
  const rest = queue.filter((i) => i.id !== focus?.id);
  const visible = showAll ? rest : rest.slice(0, NEXT_UP_VISIBLE);
  const hidden = rest.length - visible.length;
  const restHeld = held.filter((i) => i.id !== focus?.id);

  const status = done ? (
    <p key={done.at} className="fade-out text-sm text-muted">
      {done.label}: {done.title}
    </p>
  ) : queue.length > 0 ? (
    <p className="text-sm text-muted">
      {queue.length === 1 ? "One thing needs you." : `${queue.length} things need you.`}
    </p>
  ) : null;

  return (
    <div>
      <div className="h-6">{status}</div>

      {closed && (
        <button type="button" onClick={onBack} className="link-quiet mt-2 text-sm">
          {queue.length > 0 ? "Go to the next item" : "Back to inbox"}
        </button>
      )}

      {focus ? (
        <div className="mt-6">
          <ItemCard key={focus.id} item={focus} onAct={onAct} />
        </div>
      ) : (
        <div className="settle mt-16">
          <h1 className="font-display text-[1.75rem] leading-tight font-semibold tracking-tight">
            Nothing needs you right now.
          </h1>
          <p className="mt-3 max-w-[52ch] text-ink-soft">
            When an agent asks for a decision or an alert starts, it shows up here, one at a time.
          </p>
        </div>
      )}

      {rest.length > 0 && (
        <section aria-labelledby="next-up" className="mt-16 border-t border-line pt-6">
          <h2 id="next-up" className="text-sm text-muted">
            Next up
          </h2>
          <ul className="mt-2">
            {visible.map((item) => (
              <ItemRow key={item.id} item={item} onSelect={onSelect} />
            ))}
          </ul>
          {hidden > 0 && (
            <button type="button" onClick={() => setShowAll(true)} className="link-quiet mt-2 text-sm">
              Show {hidden} more
            </button>
          )}
        </section>
      )}

      {restHeld.length > 0 && (
        <details className={`disclosure ${rest.length > 0 ? "mt-6" : "mt-16 border-t border-line pt-6"}`}>
          <summary>On hold ({restHeld.length})</summary>
          <ul className="mt-2">
            {restHeld.map((item) => (
              <ItemRow key={item.id} item={item} onSelect={onSelect} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
