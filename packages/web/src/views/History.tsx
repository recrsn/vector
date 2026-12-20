import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@vector/ui/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@vector/ui/components/ui/item";
import { Fragment } from "react";
import type { LedgerEntry } from "../api.ts";
import { describeAnswer } from "@vector/ui/lib/actions.ts";
import { clockTime, dayLabel, humanize } from "@vector/ui/lib/format.ts";
import { PageHeader } from "../components/PageHeader.tsx";

function describeAction(entry: LedgerEntry): string {
  if (entry.action === "answered") return describeAnswer(entry.choices, entry.answer);
  if (entry.action === "held") return "Put on hold";
  if (entry.action === "resolved") return entry.reason === "false_alarm" ? "Closed as a false alarm" : "Marked resolved";
  return humanize(entry.action);
}

export function History({ entries, onOpen }: { entries: LedgerEntry[]; onOpen: (itemId: string) => void }) {
  const groups = new Map<string, LedgerEntry[]>();
  for (const entry of entries) {
    const label = dayLabel(entry.createdAt);
    const list = groups.get(label) ?? [];
    list.push(entry);
    groups.set(label, list);
  }

  return (
    <div className="settle">
      <PageHeader title="History" />

      {entries.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Nothing yet.</EmptyTitle>
            <EmptyDescription>Your answers will be kept here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        [...groups.entries()].map(([label, list]) => (
          <section key={label} className="mt-6 first-of-type:mt-0">
            <h2 className="px-2 text-sm text-muted-foreground">{label}</h2>
            <ItemGroup className="mt-1">
              {list.map((entry, i) => (
                <Fragment key={entry.id}>
                  {i > 0 && <ItemSeparator />}
                  <Item
                    size="sm"
                    className="w-full rounded-md px-2 text-left hover:bg-accent/50"
                    render={<button type="button" onClick={() => onOpen(entry.itemId)} />}
                  >
                    <ItemContent className="min-w-0 gap-1">
                      <ItemTitle className="block font-normal text-ink-soft">
                        <span className="font-medium text-foreground">{describeAction(entry)}</span> {entry.itemTitle}
                      </ItemTitle>
                      {entry.answer && (
                        <ItemDescription className="line-clamp-none whitespace-pre-wrap text-ink-soft">
                          “{entry.answer}”
                        </ItemDescription>
                      )}
                      {entry.note && <ItemDescription className="line-clamp-none">{entry.note}</ItemDescription>}
                    </ItemContent>
                    <ItemActions
                      className="self-start text-xs text-muted-foreground tabular-nums"
                      title={entry.createdAt}
                    >
                      {clockTime(entry.createdAt)}
                    </ItemActions>
                  </Item>
                </Fragment>
              ))}
            </ItemGroup>
          </section>
        ))
      )}
    </div>
  );
}
