import {
  scoutSource,
  type Scout,
  type ScoutChart,
  type ScoutDetail,
  type ScoutPulse,
  type ScoutsOverview,
  type ScoutTrigger,
  type ScoutWatchBrief,
  type ScoutWatchesView,
  type VectorItem,
} from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Priority } from "@vector/ui/components/Priority.tsx";
import { Alert, AlertTitle } from "@vector/ui/components/ui/alert";
import { Button } from "@vector/ui/components/ui/button";
import { Textarea } from "@vector/ui/components/ui/textarea";
import { clockTime, timeAgo } from "@vector/ui/lib/format.ts";
import { ChevronRight, CircleAlert, Pause, Pencil, Play, Plus, Power, Settings2, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar } from "./Inbox.tsx";
import { NOTEBOOK_BLOCKS, NOTEBOOK_GROUPS } from "./NotebookViz.tsx";
import { ScoutChat } from "./ScoutChat.tsx";
import { CheckBar, HistoryLegend, HistoryStrip, NotebookSignals, SignalChart, totalChecks, WatchProgress } from "./ScoutPulse.tsx";
import { ScoutTimeline } from "./ScoutTimeline.tsx";
import { moment, SignalRow } from "./Watches.tsx";

export function triggerLabel(t: ScoutTrigger): string {
  if (t.kind === "interval") {
    const m = t.everyMinutes;
    if (m % 1440 === 0) return m === 1440 ? "Daily" : `Every ${m / 1440} days`;
    if (m % 60 === 0) return m === 60 ? "Hourly" : `Every ${m / 60} hours`;
    return `Every ${m} min`;
  }
  if (t.kind === "webhook") return "Webhook";
  const what = t.itemKinds?.length ? t.itemKinds.join("/") : "item";
  return `On ${what} ${t.changes.join("/")}`;
}

/** Pending decisions a scout raised, from the overview's "Needs you" items. */
function decisionsOf(scout: Scout, needsYou: VectorItem[]): number {
  return needsYou.filter((i) => i.kind === "decision" && i.source === scoutSource(scout.name)).length;
}

/** Most urgent first: firing alerts by severity, then decisions, failures, running, then the rest. */
function urgency(s: Scout, needs: number): number {
  if (s.alerts.firing) return { P0: 0, P1: 1, P2: 2, info: 3 }[s.alerts.severity ?? "info"];
  if (needs) return 4;
  if (s.enabled && (s.lastRunStatus === "failed" || s.lastRunStatus === "interrupted")) return 5;
  if (s.status !== "idle") return 6;
  if (s.alerts.acknowledged) return 7;
  return s.enabled ? 8 : 9;
}

type Tone = "live" | "bad" | "warn" | "quiet" | "ok";

/** The scout's state in a word or two, and how loud to show it. */
function health(s: Scout, needs = 0): { text: string; tone: Tone } {
  if (s.alerts.firing) return { text: "Alerting", tone: "bad" };
  if (needs) return { text: "Needs you", tone: "warn" };
  if (s.status === "running") return { text: "Running now", tone: "live" };
  if (s.status === "queued") return { text: "Queued", tone: "live" };
  if (s.lastRunStatus === "failed" || s.lastRunStatus === "interrupted") return { text: `Last run ${s.lastRunStatus}`, tone: "bad" };
  if (!s.enabled) return { text: "Paused", tone: "quiet" };
  if (s.openWatches > 0) return { text: "Watching", tone: "live" };
  if (s.lastRunAt) return { text: "Healthy", tone: "ok" };
  return { text: "Not run yet", tone: "quiet" };
}

const HEALTH_TONE: Record<Tone, string> = {
  live: "text-primary",
  bad: "text-destructive",
  warn: "text-amber-700 dark:text-amber-400",
  quiet: "text-muted-foreground",
  ok: "text-emerald-700 dark:text-emerald-400",
};

const DOT_TONE: Record<Tone, string> = {
  live: "bg-primary",
  bad: "bg-destructive",
  warn: "bg-amber-400",
  quiet: "bg-muted-foreground/40",
  ok: "bg-emerald-600 dark:bg-emerald-500",
};

function StateLabel({ state, className = "" }: { state: { text: string; tone: Tone }; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-sm ${HEALTH_TONE[state.tone]} ${className}`}>
      <span className={`size-2 rounded-full ${DOT_TONE[state.tone]}`} aria-hidden />
      {state.text}
    </span>
  );
}

/** When it runs, in a few words. */
function schedule(s: Scout): string {
  const runs = s.triggers.length ? s.triggers.map(triggerLabel).join(", ") : "Manual only";
  return s.enabled && s.nextRunAt ? `${runs}, next ${clockTime(s.nextRunAt)}` : runs;
}

/** One sentence for the whole page: what is wrong, or that nothing is. */
function statusSentence(scouts: Scout[], needsYou: VectorItem[]): { text: string; tone: Tone } {
  const alerting = scouts.filter((s) => s.alerts.firing > 0).length;
  const needing = scouts.filter((s) => decisionsOf(s, needsYou) > 0).length;
  const failing = scouts.filter((s) => s.enabled && (s.lastRunStatus === "failed" || s.lastRunStatus === "interrupted")).length;
  const parts = [
    alerting ? `${alerting} scout${alerting === 1 ? "" : "s"} alerting` : null,
    needing ? `${needing} need${needing === 1 ? "s" : ""} you` : null,
    failing ? `${failing} with a failed last run` : null,
  ].filter(Boolean);
  if (parts.length) {
    const text = parts.join(", ");
    return { text: `${text[0]!.toUpperCase()}${text.slice(1)}.`, tone: alerting || failing ? "bad" : "warn" };
  }
  const on = scouts.filter((s) => s.enabled).length;
  return on ? { text: `All ${on} active scout${on === 1 ? " is" : "s are"} healthy.`, tone: "ok" } : { text: "Every scout is paused.", tone: "quiet" };
}

/** An item a scout raised that waits on the person, with the one action that opens it. */
function NeedsYouRow({ item, scoutTitle }: { item: VectorItem; scoutTitle: string | null }) {
  const alert = item.kind === "alert";
  return (
    <li className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
      <div className="grid min-w-0 gap-1">
        {scoutTitle && <span className="text-xs text-muted-foreground">{scoutTitle}</span>}
        <span className="text-sm font-medium text-pretty">{item.title}</span>
        <span className="line-clamp-2 text-sm text-ink-soft text-pretty">{item.summary}</span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <Priority severity={item.severity} />
          <span>{alert ? "Alert firing" : "Decision"}</span>
          <span className="tabular-nums">{timeAgo(alert ? item.lastSeenAt : item.createdAt)}</span>
        </span>
      </div>
      <Button
        size="sm"
        variant={alert ? "destructive" : "outline"}
        className="justify-self-start sm:justify-self-end"
        nativeButton={false}
        render={<Link to={alert ? `/alerts/${item.id}` : `/items/${item.id}`} />}
      >
        {alert ? "Investigate" : "Decide"}
      </Button>
    </li>
  );
}

/** A scout's open watches, folded under its row. */
function WatchList({ scout, watches }: { scout: Scout; watches: ScoutWatchBrief[] }) {
  return (
    <details className="group/watches">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform group-open/watches:rotate-90 motion-reduce:transition-none" />
        {watches.length} open watch{watches.length === 1 ? "" : "es"}
      </summary>
      <ul className="mt-2 ml-2 grid divide-y border-l pl-4">
        {watches.map((w) => (
          <li key={w.id} className="grid gap-x-6 gap-y-2 py-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <div className="grid min-w-0 gap-1">
              <Link to={`/scouts/${scout.name}/watches#watch-${w.id}`} className="truncate text-sm hover:underline">
                {w.title}
              </Link>
              <span className="truncate font-mono text-xs text-muted-foreground">{w.key}</span>
              <WatchProgress watch={w} />
            </div>
            <CheckBar checks={w.checks} label="Checks" />
          </li>
        ))}
      </ul>
    </details>
  );
}

function ScoutRow({ scout, pulse, needs, onSelect }: { scout: Scout; pulse: ScoutPulse | undefined; needs: number; onSelect: (name: string) => void }) {
  const state = health(scout, needs);
  const alerting = scout.alerts.firing + scout.alerts.acknowledged > 0;
  const line = alerting && scout.alerts.title ? scout.alerts.title : (scout.lastRunSummary ?? scout.description);
  return (
    <li className="grid gap-3 py-5">
      <div className="relative grid gap-x-8 gap-y-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
        <div className="grid min-w-0 gap-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <button
              type="button"
              onClick={() => onSelect(scout.name)}
              className={`min-w-0 truncate text-left font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/30 hover:underline ${scout.enabled ? "" : "text-muted-foreground"}`}
            >
              {scout.title}
            </button>
            <StateLabel state={state} className="sm:hidden" />
          </div>
          {line && <p className={`line-clamp-2 text-sm text-pretty ${alerting ? "text-ink-soft" : "text-muted-foreground"}`}>{line}</p>}
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
            <span>{schedule(scout)}</span>
            {scout.lastRunAt && <span>Checked {timeAgo(scout.lastRunAt)}</span>}
            {scout.enabled && scout.nextWakeAt && <span>Wakes {moment(scout.nextWakeAt)}</span>}
          </p>
          {pulse && (
            <div className="mt-1">
              <HistoryStrip pulse={pulse} />
            </div>
          )}
        </div>
        <div className="grid content-start gap-3">
          <StateLabel state={state} className="hidden justify-self-end sm:inline-flex" />
          {pulse && totalChecks(pulse.standing) > 0 && <CheckBar checks={pulse.standing} label="Standing signals" />}
        </div>
      </div>
      {pulse && pulse.watches.length > 0 && <WatchList scout={scout} watches={pulse.watches} />}
    </li>
  );
}

function Notebook({ scout, charts, onSave }: { scout: ScoutDetail; charts: ScoutChart[] | null; onSave: (bodyMd: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const blocks = useMemo(() => ({ ...NOTEBOOK_BLOCKS, signals: (text: string) => <NotebookSignals text={text} charts={charts} /> }), [charts]);
  const [text, setText] = useState(scout.notebookMd);
  useEffect(() => {
    if (!editing) setText(scout.notebookMd);
  }, [scout.notebookMd, editing]);
  const last = scout.revisions[0];
  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          {scout.notebookRevision === 0
            ? "No notebook yet. The scout starts one on its first run."
            : `Revision ${scout.notebookRevision}${last ? `, ${timeAgo(last.createdAt)}${last.runId ? " by a run" : " by a person"}` : ""}`}
        </span>
        {!editing && (
          <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setEditing(true)}>
            <Pencil />
            Edit
          </Button>
        )}
      </div>
      {editing ? (
        <>
          <Textarea rows={18} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-xs" />
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={async () => {
                await onSave(text);
                setEditing(false);
              }}
            >
              Save notebook
            </Button>
            <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : scout.notebookMd.trim() ? (
        <Markdown source={scout.notebookMd} blocks={blocks} groups={NOTEBOOK_GROUPS} />
      ) : null}
    </div>
  );
}

export interface ScoutActions {
  toggle: (scout: Scout, enabled: boolean) => Promise<void>;
  run: (scout: Scout) => Promise<void>;
  remove: (scout: Scout) => Promise<void>;
  saveNotebook: (scout: Scout, bodyMd: string) => Promise<void>;
}

/** What the detail screen loads beside the scout itself. */
export interface ScoutExtras {
  pulse: ScoutPulse;
  needsYou: VectorItem[];
  charts: ScoutChart[];
  /** Charts of the signals the notebook names, in its order. */
  notebookCharts: ScoutChart[];
  view: ScoutWatchesView;
}

const SIGNAL_ORDER = { breach: 0, unknown: 1, new: 2, ok: 3, retired: 4 } as const;
/** Signals that need no attention fold away past this many. */
const QUIET_VISIBLE = 3;
/** Timeline entries shown before "Show all". */
const TIMELINE_VISIBLE = 5;

/** Up to two charts, then every live signal: trouble first, the healthy ones folded. */
function Signals({ scout, extras }: { scout: ScoutDetail; extras: ScoutExtras }) {
  const [showAll, setShowAll] = useState(false);
  const open = extras.view.watches.filter((w) => w.status === "pending" || w.status === "watching");
  const rows = [
    ...extras.view.standing.map((signal) => ({ signal, source: "Standing" })),
    ...open.flatMap((w) => w.signals.map((signal) => ({ signal, source: w.key }))),
  ]
    .filter((r) => r.signal.status !== "retired")
    .sort((a, b) => SIGNAL_ORDER[a.signal.status] - SIGNAL_ORDER[b.signal.status]);
  const loud = rows.filter((r) => r.signal.status === "breach" || r.signal.status === "unknown");
  const quiet = rows.length - loud.length;
  const shown = showAll ? rows : rows.slice(0, loud.length + Math.min(quiet, QUIET_VISIBLE));
  const checks = { ok: 0, breach: 0, unknown: 0, fresh: 0 };
  for (const { signal } of rows) {
    if (signal.status === "new") checks.fresh += 1;
    else if (signal.status !== "retired") checks[signal.status] += 1;
  }
  return (
    <section aria-labelledby="scout-signals" className="grid gap-4">
      <div className="flex items-baseline gap-3 border-b pb-2">
        <h3 id="scout-signals" className="font-heading text-base font-semibold">
          Signals
        </h3>
        <span className="text-sm text-muted-foreground tabular-nums">
          {totalChecks(checks) ? `${checks.ok} of ${totalChecks(checks)} passing` : "None yet"}
        </span>
        <Link to={`/scouts/${scout.name}/watches`} className="ml-auto shrink-0 text-sm text-primary underline-offset-2 hover:underline">
          All watches and signals
        </Link>
      </div>
      {extras.charts.length > 0 && (
        <div className={`grid gap-4 ${extras.charts.length > 1 ? "md:grid-cols-2" : ""}`}>
          {extras.charts.map((c) => (
            <SignalChart key={c.signal.id} chart={c} />
          ))}
        </div>
      )}
      {rows.length ? (
        <ul className="-mx-4 grid divide-y">
          {shown.map((r) => (
            <SignalRow key={r.signal.id} signal={r.signal} source={r.source} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No signals yet. The scout adds them as it learns what to check.</p>
      )}
      {rows.length > shown.length || showAll ? (
        <Button variant="link" size="sm" className="h-auto justify-self-start px-0 text-muted-foreground" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show ${rows.length - shown.length} more healthy or unchecked signals`}
        </Button>
      ) : null}
    </section>
  );
}

function SectionHeading({ id, title, aside }: { id: string; title: string; aside?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 border-b pb-2">
      <h3 id={id} className="font-heading text-base font-semibold">
        {title}
      </h3>
      {aside && <span className="ml-auto text-sm text-muted-foreground">{aside}</span>}
    </div>
  );
}

function ScoutPane({ scout, extras, actions }: { scout: ScoutDetail; extras: ScoutExtras | null; actions: ScoutActions }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busy = scout.status !== "idle";
  const decisions = extras ? decisionsOf(scout, extras.needsYou) : 0;
  const state = health(scout, decisions);
  const headline = scout.alerts.firing && scout.alerts.title ? scout.alerts.title : scout.lastRunSummary;
  // Not every scout verifies things: a triage scout has no signals or watches, so those sections stay away.
  const usesSignals = !!extras && (extras.view.standing.length > 0 || extras.view.watches.some((w) => w.signals.length > 0));
  const usesWatches = !!extras && extras.view.watches.length > 0;
  return (
    <article className="grid gap-8 pb-32">
      {decisions > 0 && (
        <Alert className="border-amber-400/60 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <CircleAlert />
          <AlertTitle className="flex flex-wrap gap-x-3">
            {decisions === 1 ? "1 decision waits for you." : `${decisions} decisions wait for you.`}
            <Link to="/" className="underline underline-offset-2">
              Open the Inbox
            </Link>
          </AlertTitle>
        </Alert>
      )}
      <header className="grid gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 className="font-heading text-xl font-semibold tracking-tight">{scout.title}</h2>
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" onClick={() => void actions.run(scout)}>
              <Play />
              {busy ? "Run again after this" : "Run now"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void actions.toggle(scout, !scout.enabled)}>
              {scout.enabled ? <Pause /> : <Power />}
              {scout.enabled ? "Pause" : "Resume"}
            </Button>
            <Button size="sm" variant="ghost" nativeButton={false} render={<Link to={`/scouts/${scout.name}/settings`} />}>
              <Settings2 />
              Settings
            </Button>
            {confirmDelete ? (
              <>
                <Button size="sm" variant="destructive" onClick={() => void actions.remove(scout)}>
                  Delete {scout.name} and its runs
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <Button size="icon-sm" variant="ghost" aria-label="Delete scout" onClick={() => setConfirmDelete(true)}>
                <Trash2 />
              </Button>
            )}
          </div>
        </div>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground tabular-nums">
          <StateLabel state={state} />
          <span>{schedule(scout)}</span>
          {scout.lastRunAt && <span>Checked {timeAgo(scout.lastRunAt)}</span>}
          {scout.enabled && scout.nextWakeAt && <span>Wakes {moment(scout.nextWakeAt)}</span>}
        </p>
        {headline && <p className="max-w-[68ch] text-lg leading-snug text-pretty">{headline}</p>}
        {scout.description && <p className="max-w-[68ch] text-sm text-muted-foreground text-pretty">{scout.description}</p>}
      </header>

      {extras && usesSignals && <Signals scout={scout} extras={extras} />}

      {extras && (
        <section aria-labelledby="scout-history" className="grid gap-3">
          <SectionHeading id="scout-history" title="History" aside="Last 30 days" />
          <HistoryStrip pulse={extras.pulse} />
          <HistoryLegend withBefore={extras.pulse.history.some((d) => d.state === "before")} />
        </section>
      )}

      {usesWatches && extras && (
        <section aria-labelledby="scout-watches" className="grid content-start gap-3">
          <SectionHeading id="scout-watches" title="Watches" aside={`${extras.pulse.watches.length} open`} />
          {extras.pulse.watches.length > 0 ? (
            <ul className="grid divide-y">
              {extras.pulse.watches.map((w) => (
                <li key={w.id} className="grid gap-2 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <Link to={`/scouts/${scout.name}/watches#watch-${w.id}`} className="min-w-0 truncate text-sm font-medium hover:underline">
                      {w.title}
                    </Link>
                    <span className="shrink-0 text-xs text-muted-foreground">{w.status === "pending" ? "Waiting to ship" : "Watching"}</span>
                  </div>
                  <span className="truncate font-mono text-xs text-muted-foreground">{w.key}</span>
                  <WatchProgress watch={w} />
                  <CheckBar checks={w.checks} label="Checks" />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No open watches.{" "}
              <Link to={`/scouts/${scout.name}/watches`} className="text-primary underline-offset-2 hover:underline">
                See closed watches
              </Link>
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="scout-notebook" className="grid gap-3">
        <SectionHeading id="scout-notebook" title="Notebook" />
        <Notebook scout={scout} charts={extras ? extras.notebookCharts : null} onSave={(md) => actions.saveNotebook(scout, md)} />
      </section>

      <section aria-labelledby="scout-timeline" className="grid content-start gap-3">
        <SectionHeading id="scout-timeline" title="Timeline" />
        <ScoutTimeline events={scout.timeline} scoutName={scout.name} limit={TIMELINE_VISIBLE} />
      </section>
      <ScoutChat key={scout.id} scout={scout} />
    </article>
  );
}

export function ScoutsView({
  scouts,
  overview,
  focus,
  extras,
  onSelect,
  onBack,
  onCreate,
  actions,
}: {
  scouts: Scout[];
  overview: ScoutsOverview | null;
  /** The open scout; null shows the list. */
  focus: ScoutDetail | null;
  extras: ScoutExtras | null;
  onSelect: (name: string) => void;
  onBack: () => void;
  onCreate: () => void;
  actions: ScoutActions;
}) {
  if (focus) {
    return (
      <div className="grid gap-4">
        <BackBar label="Scouts" onBack={onBack} />
        <ScoutPane key={focus.id} scout={focus} extras={extras} actions={actions} />
      </div>
    );
  }
  const needsYou = overview?.needsYou ?? [];
  const pulses = new Map((overview?.pulses ?? []).map((p) => [p.scoutId, p]));
  const titles = new Map(scouts.map((s) => [scoutSource(s.name), s.title]));
  const sorted = [...scouts].sort((a, b) => urgency(a, decisionsOf(a, needsYou)) - urgency(b, decisionsOf(b, needsYou)) || a.title.localeCompare(b.title));
  const sentence = statusSentence(scouts, needsYou);
  const withBefore = [...pulses.values()].some((p) => p.history.some((d) => d.state === "before"));
  return (
    <>
      <PageHeader title="Scouts">
        <Button size="sm" variant="outline" onClick={onCreate}>
          <Plus />
          New scout
        </Button>
      </PageHeader>
      <div className="grid gap-10 pb-16">
        <p className="-mt-1 flex items-center gap-2 border-b pb-3">
          <span className={`size-2 rounded-full ${DOT_TONE[sentence.tone]}`} aria-hidden />
          <span className="text-sm">{sentence.text}</span>
        </p>
        {needsYou.length > 0 && (
          <section aria-labelledby="needs-you" className="grid">
            <h2 id="needs-you" className="flex items-baseline gap-2 border-b pb-2 font-heading text-base font-semibold">
              Needs you <span className="font-normal text-muted-foreground tabular-nums">{needsYou.length}</span>
            </h2>
            <ul className="grid divide-y">
              {needsYou.map((item) => (
                <NeedsYouRow key={item.id} item={item} scoutTitle={titles.get(item.source ?? "") ?? null} />
              ))}
            </ul>
          </section>
        )}
        <section aria-labelledby="all-scouts" className="grid">
          <h2 id="all-scouts" className="flex items-baseline gap-2 border-b pb-2 font-heading text-base font-semibold">
            Scouts <span className="font-normal text-muted-foreground tabular-nums">{scouts.length}</span>
          </h2>
          <ol aria-label="Scouts" className="grid divide-y">
            {sorted.map((s) => (
              <ScoutRow key={s.id} scout={s} pulse={pulses.get(s.id)} needs={decisionsOf(s, needsYou)} onSelect={onSelect} />
            ))}
          </ol>
          {overview && (
            <div className="border-t pt-3">
              <HistoryLegend withBefore={withBefore} />
            </div>
          )}
        </section>
      </div>
    </>
  );
}
