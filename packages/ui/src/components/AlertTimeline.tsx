import type { AlertTimelineEntry } from "@vector/shared";
import { BellOff, ChevronRight, CircleAlert, CircleCheck, Eye, PencilLine, Repeat } from "lucide-react";
import { Fragment, useState } from "react";
import { clockTime, dayLabel, timeAgo } from "../lib/format.ts";
import { Body, Links } from "./Body.tsx";
import { Priority } from "./Priority.tsx";
import { Button } from "./ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "./ui/item";

interface Row {
  entry: AlertTimelineEntry;
  previous: AlertTimelineEntry | null;
}

/** Changes the timeline shows. Metadata is not shown anywhere in the UI. */
function shown(e: AlertTimelineEntry) {
  return e.changes.filter((c) => c !== "metadata");
}

function who(actor: AlertTimelineEntry["actor"]): string {
  if (actor === "ui") return "by you";
  if (actor === "mcp") return "by an agent";
  return "by the source";
}

const STATUS_WORD = {
  firing: "Firing",
  acknowledged: "Acknowledged",
  silenced: "Silenced",
  resolved: "Resolved",
} as const;

function headline(e: AlertTimelineEntry): string {
  if (e.kind === "report") {
    if (e.previousStatus === null) return e.state === "resolved" ? "Reported as resolved" : "Started firing";
    if (e.previousStatus === "resolved" && e.status === "firing") return "Fired again";
    if (e.changes.includes("status") && e.status === "resolved") return "Resolved by the source";
    if (shown(e).length > 0) return "Reported with new data";
    return e.repeats > 1 ? `Reported ${e.repeats} more times` : "Reported again";
  }
  if (e.kind === "edit") return `Details updated ${who(e.actor)}`;
  if (e.status === "firing") {
    return `${e.previousStatus === "silenced" ? "Unsilenced" : "Reopened"} ${who(e.actor)}`;
  }
  if (e.reason === "false_alarm") return `Closed as a false alarm ${who(e.actor)}`;
  return `${STATUS_WORD[e.status]} ${who(e.actor)}`;
}

function Icon({ e }: { e: AlertTimelineEntry }) {
  if (e.kind === "edit") return <PencilLine />;
  if (e.kind === "report" && e.previousStatus !== null && shown(e).length === 0) return <Repeat />;
  if (e.status === "resolved") return <CircleCheck className="text-primary" />;
  if (e.status === "acknowledged") return <Eye />;
  if (e.status === "silenced") return <BellOff />;
  return <CircleAlert className="text-destructive" />;
}

/** "8:40 PM", or "Yesterday 8:40 PM" for earlier days. */
function when(iso: string): string {
  const day = dayLabel(iso);
  return day === "Today" ? clockTime(iso) : `${day}, ${clockTime(iso)}`;
}

function Entry({ row }: { row: Row }) {
  const e = row.entry;
  const [open, setOpen] = useState(false);
  const severityChanged = e.changes.includes("severity") && row.previous;
  const showSummary = e.summary !== null && (e.previousStatus === null || e.changes.includes("summary"));
  const range = e.repeats > 1 && when(e.createdAt) !== when(e.lastAt);

  return (
    <Item size="sm" role="listitem" className="items-start px-0">
      <ItemMedia variant="icon">
        <Icon e={e} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="flex-wrap">
          {headline(e)}
          <time dateTime={e.lastAt} title={e.lastAt} className="text-xs font-normal text-muted-foreground tabular-nums">
            {range ? `${when(e.createdAt)} to ` : ""}
            {when(e.lastAt)} · {timeAgo(e.lastAt)}
          </time>
        </ItemTitle>
        {severityChanged && row.previous && (
          <div className="flex items-center gap-1.5">
            <Priority severity={row.previous.severity} />
            <ChevronRight className="size-3 text-muted-foreground" aria-label="to" />
            <Priority severity={e.severity} />
          </div>
        )}
        {e.changes.includes("title") && e.title && <ItemDescription>Now “{e.title}”</ItemDescription>}
        {showSummary && <ItemDescription className="line-clamp-none">{e.summary}</ItemDescription>}
        {e.note && (
          <blockquote className="mt-0.5 max-w-[68ch] border-l-2 border-border pl-3 text-sm whitespace-pre-wrap text-ink-soft">
            {e.note}
          </blockquote>
        )}
        {e.changes.includes("links") && <Links links={e.links} />}
        {e.bodyMd && (
          <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger render={<Button variant="link" size="sm" className="h-auto px-0 text-muted-foreground" />}>{open ? "Hide details" : e.previousStatus === null ? "Show details" : "Show new details"}</CollapsibleTrigger>
            <CollapsibleContent>
              <Body source={e.bodyMd} />
            </CollapsibleContent>
          </Collapsible>
        )}
      </ItemContent>
    </Item>
  );
}

/**
 * Everything that happened to one alert, newest first. The server folds
 * runs of repeat reports with no new data into one entry.
 */
export function AlertTimeline({ entries, className }: { entries: AlertTimelineEntry[]; className?: string }) {
  if (entries.length === 0) return null;
  const rows = entries.map((entry, i) => ({ entry, previous: entries[i - 1] ?? null })).reverse();
  return (
    <section aria-labelledby="alert-timeline" className={className}>
      <h2 id="alert-timeline" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Timeline
      </h2>
      <ItemGroup className="mt-1">
        {rows.map((row, i) => (
          <Fragment key={row.entry.id}>
            {i > 0 && <ItemSeparator />}
            <Entry row={row} />
          </Fragment>
        ))}
      </ItemGroup>
    </section>
  );
}
