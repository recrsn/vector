import type { ItemDetail, VectorItem } from "@vector/shared";
import { useRef } from "react";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { timeAgo } from "@vector/ui/lib/format.ts";
import { priority } from "@vector/ui/lib/items.ts";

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

function hint(item: VectorItem): string | null {
  if (item.kind === "alert") return item.status === "firing" ? "Alert" : "Acknowledged";
  if (item.options.length > 0) {
    return item.multiSelect ? `${item.options.length} options, pick any` : `${item.options.length} options`;
  }
  return null;
}

function Row({
  item,
  selected,
  onSelect,
}: {
  item: VectorItem;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const prio = priority(item.severity);
  const extra = hint(item);
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(item.id)}
        className={`group relative flex w-full flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors ${
          selected ? "bg-surface shadow-[inset_0_0_0_1px_var(--line)]" : "hover:bg-surface/60"
        }`}
      >
        {prio && (
          <span
            aria-hidden
            className={`absolute top-2.5 bottom-2.5 left-0 w-0.5 rounded-full ${prio.urgent ? "bg-urgent" : "bg-muted"}`}
          />
        )}
        <span className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate font-medium ${selected ? "text-ink" : "text-ink-soft group-hover:text-ink"}`}>
            {item.title}
          </span>
          <span className="shrink-0 text-xs text-muted tabular-nums">{timeAgo(item.createdAt)}</span>
        </span>
        <span className="truncate text-sm text-muted">{item.summary}</span>
        {(extra || prio?.urgent || item.source) && (
          <span className="flex gap-2 text-xs text-muted">
            {prio?.urgent && <span className="text-urgent">{prio.text}</span>}
            {extra && <span>{extra}</span>}
            {item.source && <span className="truncate">{item.source}</span>}
          </span>
        )}
      </button>
    </li>
  );
}

/**
 * Two panes: everything that waits on the person on the left, the chosen
 * item on the right. On narrow screens the list stacks above the item.
 */
export function Inbox({ queue, held, focus, closed, done, onSelect, onBack, onAct }: InboxProps) {
  const empty = queue.length === 0 && held.length === 0;
  const pane = useRef<HTMLElement>(null);
  // On narrow screens the list comes first; bring the chosen item into view.
  const select = (id: string) => {
    onSelect(id);
    if (window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => pane.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
    }
  };

  const status = done ? (
    <p key={done.at} className="fade-out truncate text-sm text-muted">
      {done.label}: {done.title}
    </p>
  ) : (
    <p className="text-sm text-muted">
      {queue.length === 0
        ? "Nothing needs you."
        : queue.length === 1
          ? "One thing needs you."
          : `${queue.length} things need you.`}
    </p>
  );

  return (
    <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(17rem,21rem)_minmax(0,1fr)] lg:items-start lg:gap-6">
      <aside aria-label="Inbox">
        <div className="flex h-6 items-center px-3">{status}</div>
        {queue.length > 0 && (
          <ul className="mt-1 space-y-0.5">
            {queue.map((item) => (
              <Row key={item.id} item={item} selected={item.id === focus?.id} onSelect={select} />
            ))}
          </ul>
        )}
        {held.length > 0 && (
          <section aria-labelledby="on-hold" className="mt-4">
            <h2 id="on-hold" className="px-3 text-xs font-medium tracking-wide text-muted uppercase">
              On hold · {held.length}
            </h2>
            <ul className="mt-1 space-y-0.5">
              {held.map((item) => (
                <Row key={item.id} item={item} selected={item.id === focus?.id} onSelect={select} />
              ))}
            </ul>
          </section>
        )}
      </aside>

      <section
        ref={pane}
        aria-label="Selected item"
        style={{ "--card-bg": "var(--surface)" } as React.CSSProperties}
        className="scroll-mt-4 rounded-xl border border-line bg-surface p-5 lg:sticky lg:top-4"
      >
        {closed && (
          <button type="button" onClick={onBack} className="link-quiet mb-3 text-sm">
            {queue.length > 0 ? "Go to the next item" : "Back to inbox"}
          </button>
        )}
        {focus ? (
          <ItemCard key={focus.id} item={focus} onAct={onAct} />
        ) : (
          <div className="settle py-6">
            <h1 className="font-display text-xl font-semibold tracking-tight">
              {empty ? "Nothing needs you right now." : "Pick an item."}
            </h1>
            <p className="mt-2 max-w-[52ch] text-ink-soft">
              When an agent asks for a decision or an alert starts, it shows up in this list.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
