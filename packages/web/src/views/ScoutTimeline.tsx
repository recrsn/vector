import { Button } from "@vector/ui/components/ui/button";
import type { ScoutRunStatus, ScoutTimelineEvent } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Priority } from "@vector/ui/components/Priority.tsx";
import { clockTime, dayLabel } from "@vector/ui/lib/format.ts";
import { cn } from "cn";
import { BookOpen, ChevronRight, CircleAlert, CircleCheck, FilePen, Megaphone, NotebookPen, Play, Siren, Vote, Wrench } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";

const RUN_FAILED = new Set<ScoutRunStatus>(["failed", "interrupted"]);

function when(at: string): string {
  const day = dayLabel(at);
  return day === "Today" ? clockTime(at) : `${day}, ${clockTime(at)}`;
}

function runDuration(startedAt: string | null, finishedAt: string | null): string | null {
  if (!startedAt || !finishedAt) return null;
  const sec = Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000);
  return sec < 90 ? `${sec} s` : `${Math.round(sec / 60)} min`;
}

/** The line a person scans: an icon, what happened, and how loud. */
function headline(e: ScoutTimelineEvent, scoutName: string): { icon: ReactNode; title: ReactNode; tone?: "bad" | "live"; body: ReactNode } {
  switch (e.type) {
    case "run": {
      const r = e.run;
      const failed = RUN_FAILED.has(r.status);
      const live = r.status === "running" || r.status === "queued";
      const facts = [
        runDuration(r.startedAt, r.finishedAt),
        r.outputs.itemIds.length ? `${r.outputs.itemIds.length} reported` : null,
      ].filter(Boolean);
      return {
        icon: failed ? <CircleAlert /> : live ? <Play /> : <CircleCheck />,
        tone: failed ? "bad" : live ? "live" : undefined,
        title: (
          <span className="truncate">
            {r.tier === "checker" ? (live ? "Checking" : failed ? `Check ${r.status}` : "Checked") : live ? "Running" : failed ? `Run ${r.status}` : "Ran"}
            <span className="text-muted-foreground">
              {r.trigger.kind === "manual"
                ? ", started by hand"
                : r.trigger.kind === "escalation"
                  ? ", escalated by a check"
                  : r.trigger.kind === "scheduled"
                    ? ", woken for a watch"
                    : r.trigger.kind === "feedback"
                      ? ", to learn from a false alarm"
                      : `, ${r.trigger.kind}`}
            </span>
            {facts.length > 0 && <span className="text-muted-foreground">, {facts.join(", ")}</span>}
          </span>
        ),
        body: (
          <div className="grid gap-2">
            {r.error && <p className="text-sm whitespace-pre-wrap text-destructive">{r.error}</p>}
            {r.resultText && <Markdown source={r.resultText} className="text-sm" />}
            {!r.error && !r.resultText && <p className="text-sm text-muted-foreground">{live ? "Still running." : "No summary."}</p>}
            <Link to={`/scouts/${scoutName}/runs/${r.id}`} className="w-fit text-sm text-primary underline-offset-2 hover:underline">
              Open the run trace
            </Link>
          </div>
        ),
      };
    }
    case "alert": {
      const { entry, item } = e;
      const resolved = entry.state === "resolved" || entry.status === "resolved";
      const verb =
        entry.reason === "false_alarm"
          ? "Alert closed as a false alarm"
          : entry.kind === "status"
            ? `Alert ${entry.status}`
          : resolved
            ? "Alert resolved"
            : entry.previousStatus === "firing"
              ? "Alert changed"
              : "Alert fired";
      return {
        icon: <Siren />,
        tone: resolved || entry.kind === "status" ? undefined : "bad",
        title: (
          <>
            <Priority severity={entry.severity} />
            <span>{verb}:</span>
            <span className="truncate">{entry.title ?? item.title}</span>
            {entry.repeats > 1 && <span className="text-muted-foreground">({entry.repeats} reports)</span>}
          </>
        ),
        body: (
          <div className="grid gap-2">
            <p className="text-sm">{entry.summary ?? item.summary}</p>
            {entry.bodyMd && <Markdown source={entry.bodyMd} className="text-sm" />}
            {entry.note && <p className="border-l-2 border-border pl-3 text-sm whitespace-pre-wrap">{entry.note}</p>}
            <Link to={`/items/${item.id}`} className="w-fit text-sm text-primary underline-offset-2 hover:underline">
              Open the alert
            </Link>
          </div>
        ),
      };
    }
    case "update":
    case "decision":
      return {
        icon: e.type === "update" ? <Megaphone /> : <Vote />,
        title: (
          <>
            <span>{e.type === "update" ? "Update:" : "Asked:"}</span>
            <span className="truncate">{e.item.title}</span>
          </>
        ),
        body: (
          <div className="grid gap-2">
            <p className="text-sm">{e.item.summary}</p>
            <Link to={`/items/${e.item.id}`} className="w-fit text-sm text-primary underline-offset-2 hover:underline">
              Open the {e.type}
            </Link>
          </div>
        ),
      };
    case "event": {
      const { event } = e;
      const label = event.kind === "fix" ? "Fixed:" : event.kind === "change" ? "Changed:" : "Noted:";
      return {
        icon: event.kind === "fix" ? <Wrench /> : event.kind === "change" ? <FilePen /> : <NotebookPen />,
        title: (
          <>
            <span>{label}</span>
            <span className="truncate">{event.title}</span>
          </>
        ),
        body: (
          <div className="grid gap-2">
            {event.bodyMd ? <Markdown source={event.bodyMd} className="text-sm" /> : <p className="text-sm text-muted-foreground">No details.</p>}
            {event.runId && (
              <Link to={`/scouts/${scoutName}/runs/${event.runId}`} className="w-fit text-sm text-primary underline-offset-2 hover:underline">
                Open the run trace
              </Link>
            )}
          </div>
        ),
      };
    }
    case "notebook":
      return {
        icon: <BookOpen />,
        title: (
          <span className="truncate">
            Notebook revision {e.revision}
            <span className="text-muted-foreground">{e.runId ? ", by a run" : ", by hand or Claude"}</span>
          </span>
        ),
        body: e.note ? <p className="text-sm">{e.note}</p> : <p className="text-sm text-muted-foreground">No note.</p>,
      };
  }
}

function Entry({ event, scoutName }: { event: ScoutTimelineEvent; scoutName: string }) {
  const [open, setOpen] = useState(false);
  const h = headline(event, scoutName);
  return (
    <li className="relative grid gap-2 pb-4 pl-7 last:pb-0">
      <span
        className={cn(
          "absolute top-0.5 left-0 flex size-5 items-center justify-center rounded-full bg-background ring-4 ring-background [&_svg]:size-4",
          h.tone === "bad" ? "text-destructive" : h.tone === "live" ? "text-primary" : "text-muted-foreground",
        )}
      >
        {h.icon}
      </span>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="group flex min-w-0 items-center gap-2 rounded-lg text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
      >
        <span className={cn("flex min-w-0 flex-1 items-center gap-1.5", h.tone === "bad" && "text-destructive")}>{h.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when(event.at)}</span>
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open && <div className="rounded-xl border bg-card px-4 py-3">{h.body}</div>}
    </li>
  );
}

/** What the scout did and raised, newest first. Each entry opens to its details. */
export function ScoutTimeline({ events, scoutName, limit }: { events: ScoutTimelineEvent[]; scoutName: string; limit?: number }) {
  const [all, setAll] = useState(false);
  if (!events.length) return <p className="text-sm text-muted-foreground">Nothing yet. Runs, alerts, updates and events show here.</p>;
  const shown = limit && !all ? events.slice(0, limit) : events;
  return (
    <div className="grid gap-2">
      <ol className="relative grid before:absolute before:top-2 before:bottom-2 before:left-2.5 before:w-px before:bg-border">
        {shown.map((e, i) => (
          <Entry key={`${e.type}-${e.at}-${i}`} event={e} scoutName={scoutName} />
        ))}
      </ol>
      {limit && events.length > limit && (
        <Button variant="link" size="sm" className="h-auto justify-self-start px-0 text-muted-foreground" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${events.length} events`}
        </Button>
      )}
    </div>
  );
}
