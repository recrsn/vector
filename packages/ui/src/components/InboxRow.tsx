import type { VectorItem } from "@vector/shared";
import { Item, ItemContent, ItemDescription, ItemTitle } from "./ui/item";
import { Priority } from "./Priority.tsx";
import { timeAgo } from "../lib/format.ts";

function hint(item: VectorItem): string | null {
  if (item.kind === "alert") return "Alert";
  if (item.options.length > 0) {
    return item.multiSelect ? `${item.options.length} options, pick any` : `${item.options.length} options`;
  }
  return null;
}

/** One row in an inbox list: title, age, summary, priority and origin. */
export function InboxRow({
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
      size="sm"
      variant={selected ? "outline" : "default"}
      role="listitem"
      className={`w-full rounded-lg px-3 py-2 text-left ${selected ? "bg-accent" : "hover:bg-accent/50"}`}
      render={<button type="button" aria-current={selected ? "true" : undefined} onClick={() => onSelect(item.id)} />}
    >
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="w-full">
          <span className={`min-w-0 flex-1 truncate ${selected ? "text-foreground" : "text-ink-soft"}`}>
            {item.title}
          </span>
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
    </Item>
  );
}
