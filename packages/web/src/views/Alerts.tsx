import type { ItemDetail, VectorItem } from "@vector/shared";
import { useState } from "react";
import { AlertTimeline } from "@vector/ui/components/AlertTimeline.tsx";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import { Priority } from "@vector/ui/components/Priority.tsx";
import { Button } from "@vector/ui/components/ui/button";
import { Card, CardContent } from "@vector/ui/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@vector/ui/components/ui/empty";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@vector/ui/components/ui/item";
import { Separator } from "@vector/ui/components/ui/separator";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { timeAgo } from "@vector/ui/lib/format.ts";
import { BellOff } from "lucide-react";
import { BackBar, type Done, type PaneLayout } from "./Inbox.tsx";

export interface AlertGroups {
  firing: VectorItem[];
  acknowledged: VectorItem[];
  silenced: VectorItem[];
  resolved: VectorItem[];
}

interface AlertsProps {
  groups: AlertGroups;
  focus: VectorItem | ItemDetail | null;
  done: Done | null;
  layout: PaneLayout;
  onSelect: (id: string) => void;
  onBack: () => void;
  onAct: (item: VectorItem, action: ItemAction, note?: string) => Promise<void>;
}

/** Resolved alerts shown before "Show all". */
const RESOLVED_VISIBLE = 10;

function reports(item: VectorItem): string {
  return item.occurrenceCount === 1 ? "1 report" : `${item.occurrenceCount} reports`;
}

function AlertRow({
  item,
  selected,
  onSelect,
}: {
  item: VectorItem;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const quiet = item.status === "resolved" || item.status === "silenced";
  return (
    <Item
      size="sm"
      variant={selected ? "outline" : "default"}
      role="listitem"
      className={`w-full rounded-lg px-3 py-2 text-left ${selected ? "bg-card" : "hover:bg-card/60"}`}
      render={<button type="button" aria-current={selected ? "true" : undefined} onClick={() => onSelect(item.id)} />}
    >
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="w-full">
          <span
            className={`min-w-0 flex-1 truncate ${
              selected ? "text-foreground" : quiet ? "text-muted-foreground" : "text-ink-soft"
            }`}
          >
            {item.title}
          </span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums" title="Last report">
            {timeAgo(item.lastSeenAt)}
          </span>
        </ItemTitle>
        <ItemDescription className="line-clamp-1 text-pretty">{item.summary}</ItemDescription>
        <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {!quiet && <Priority severity={item.severity} />}
          <span className="shrink-0">{reports(item)}</span>
          {item.source && <span className="truncate">{item.source}</span>}
        </span>
      </ItemContent>
    </Item>
  );
}

function Section({
  id,
  title,
  items,
  focusId,
  onSelect,
  first,
}: {
  id: string;
  title: string;
  items: VectorItem[];
  focusId: string | undefined;
  onSelect: (id: string) => void;
  first: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={`alerts-${id}`} className={first ? "mt-1" : "mt-3"}>
      {!first && <Separator className="mb-3" />}
      <h2 id={`alerts-${id}`} className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {title} · {items.length}
      </h2>
      <ItemGroup className="mt-1 gap-0.5">
        {items.map((item) => (
          <AlertRow key={item.id} item={item} selected={item.id === focusId} onSelect={onSelect} />
        ))}
      </ItemGroup>
    </section>
  );
}

/**
 * Every alert by status on the left; the chosen alert with its timeline on
 * the right. On narrow screens they are two screens in a stack.
 */
export function AlertsView({ groups, focus, done, layout, onSelect, onBack, onAct }: AlertsProps) {
  const [allResolved, setAllResolved] = useState(false);
  const select = onSelect;

  const resolved = allResolved ? groups.resolved : groups.resolved.slice(0, RESOLVED_VISIBLE);
  const sections = [
    { id: "firing", title: "Firing", items: groups.firing },
    { id: "acknowledged", title: "Acknowledged", items: groups.acknowledged },
    { id: "silenced", title: "Silenced", items: groups.silenced },
    { id: "resolved", title: "Resolved", items: resolved },
  ].filter((s) => s.items.length > 0);
  const firing = groups.firing.length;
  const timeline = focus && "timeline" in focus ? focus.timeline : undefined;

  return (
    <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(17rem,21rem)_minmax(0,1fr)] lg:items-start lg:gap-6">
      {layout !== "detail" && (
        <aside aria-label="Alerts">
          <div className="flex h-6 items-center px-3">
            {done ? (
              <p key={done.at} className="fade-out truncate text-sm text-muted-foreground">
                {done.label}: {done.title}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                {firing === 0
                  ? "No alert is firing."
                  : firing === 1
                    ? "One alert is firing."
                    : `${firing} alerts are firing.`}
              </p>
            )}
          </div>
          {sections.map((s, i) => (
            <Section key={s.id} {...s} first={i === 0} focusId={focus?.id} onSelect={select} />
          ))}
          {groups.resolved.length > RESOLVED_VISIBLE && (
            <Button
              variant="link"
              size="sm"
              onClick={() => setAllResolved((v) => !v)}
              className="mt-1 h-auto px-3 text-muted-foreground"
            >
              {allResolved ? "Show fewer" : `Show all ${groups.resolved.length} resolved`}
            </Button>
          )}
          {layout === "list" && sections.length === 0 && (
            <Empty className="settle border-0 p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BellOff />
                </EmptyMedia>
                <EmptyTitle>No alerts yet.</EmptyTitle>
                <EmptyDescription>
                  Agents report alerts here. Each report adds to the alert's timeline.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </aside>
      )}

      {layout === "detail" && <BackBar label="Alerts" onBack={onBack} />}
      {(layout === "split" || (layout === "detail" && focus)) && (
        <Card
          role="region"
          aria-label="Selected alert"
          style={{ "--card-bg": "var(--card)" } as React.CSSProperties}
          className="gap-0 py-5 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto"
        >
          <CardContent className="px-5">
            {focus ? (
              <>
                <ItemCard key={focus.id} item={focus} onAct={onAct} />
                {timeline && timeline.length > 0 && (
                  <>
                    <Separator className="my-5" />
                    <AlertTimeline entries={timeline} />
                  </>
                )}
              </>
            ) : (
              <Empty className="settle border-0 p-6">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <BellOff />
                  </EmptyMedia>
                  <EmptyTitle>{sections.length === 0 ? "No alerts yet." : "Pick an alert."}</EmptyTitle>
                  <EmptyDescription>
                    Agents report alerts here. Each report adds to the alert's timeline.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
