import type { ItemDetail, VectorItem } from "@vector/shared";
import { useRef } from "react";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import { Button } from "@vector/ui/components/ui/button";
import { Card, CardContent } from "@vector/ui/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@vector/ui/components/ui/empty";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@vector/ui/components/ui/item";
import { Separator } from "@vector/ui/components/ui/separator";
import { ArrowLeft, Inbox } from "lucide-react";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { timeAgo } from "@vector/ui/lib/format.ts";
import { Priority } from "@vector/ui/components/Priority.tsx";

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
  const extra = hint(item);
  return (
    <Item
      asChild
      size="sm"
      variant={selected ? "outline" : "default"}
      role="listitem"
      className={`w-full rounded-lg px-3 py-2 text-left ${selected ? "bg-card" : "hover:bg-card/60"}`}
    >
      <button type="button" aria-current={selected ? "true" : undefined} onClick={() => onSelect(item.id)}>
        <ItemContent className="min-w-0 gap-0.5">
          <ItemTitle className="w-full">
            <span className={`min-w-0 flex-1 truncate ${selected ? "text-foreground" : "text-ink-soft"}`}>{item.title}</span>
            <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
              {timeAgo(item.createdAt)}
            </span>
          </ItemTitle>
          <ItemDescription className="line-clamp-1 text-pretty">{item.summary}</ItemDescription>
          <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <Priority severity={item.severity} />
            {extra && <span className="shrink-0">{extra}</span>}
            {item.source && <span className="truncate">{item.source}</span>}
          </span>
        </ItemContent>
      </button>
    </Item>
  );
}

/**
 * Two panes: everything that waits on the person on the left, the chosen
 * item on the right. On narrow screens the list stacks above the item.
 */
export function InboxView({ queue, held, focus, closed, done, onSelect, onBack, onAct }: InboxProps) {
  const empty = queue.length === 0 && held.length === 0;
  const pane = useRef<HTMLDivElement>(null);
  // On narrow screens the list comes first; bring the chosen item into view.
  const select = (id: string) => {
    onSelect(id);
    if (window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => pane.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
    }
  };

  const status = done ? (
    <p key={done.at} className="fade-out truncate text-sm text-muted-foreground">
      {done.label}: {done.title}
    </p>
  ) : (
    <p className="text-sm text-muted-foreground">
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
          <ItemGroup className="mt-1 gap-0.5">
            {queue.map((item) => (
              <Row key={item.id} item={item} selected={item.id === focus?.id} onSelect={select} />
            ))}
          </ItemGroup>
        )}
        {held.length > 0 && (
          <section aria-labelledby="on-hold" className="mt-3">
            <Separator className="mb-3" />
            <h2 id="on-hold" className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              On hold · {held.length}
            </h2>
            <ItemGroup className="mt-1 gap-0.5">
              {held.map((item) => (
                <Row key={item.id} item={item} selected={item.id === focus?.id} onSelect={select} />
              ))}
            </ItemGroup>
          </section>
        )}
      </aside>

      <Card
        ref={pane}
        role="region"
        aria-label="Selected item"
        style={{ "--card-bg": "var(--card)" } as React.CSSProperties}
        className="scroll-mt-4 gap-0 py-5 lg:sticky lg:top-4"
      >
        <CardContent className="px-5">
        {closed && (
          <Button variant="link" size="sm" onClick={onBack} className="mb-2 h-auto px-0 text-muted-foreground">
            <ArrowLeft />
            {queue.length > 0 ? "Go to the next item" : "Back to inbox"}
          </Button>
        )}
        {focus ? (
          <ItemCard key={focus.id} item={focus} onAct={onAct} />
        ) : (
          <Empty className="settle border-0 p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Inbox />
              </EmptyMedia>
              <EmptyTitle>{empty ? "Nothing needs you right now." : "Pick an item."}</EmptyTitle>
              <EmptyDescription>
                When an agent asks for a decision or an alert starts, it shows up in this list.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        </CardContent>
      </Card>
    </div>
  );
}
