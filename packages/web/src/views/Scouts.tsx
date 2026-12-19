import type { Scout, ScoutDetail, ScoutTrigger } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Button } from "@vector/ui/components/ui/button";
import { Textarea } from "@vector/ui/components/ui/textarea";
import { clockTime, timeAgo } from "@vector/ui/lib/format.ts";
import { Pause, Pencil, Play, Power, Plus, Settings2, Siren, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar } from "./Inbox.tsx";
import { NOTEBOOK_BLOCKS, NOTEBOOK_GROUPS } from "./NotebookViz.tsx";
import { ScoutChat } from "./ScoutChat.tsx";
import { ScoutTimeline } from "./ScoutTimeline.tsx";
import { moment, WatchSummaryRow } from "./Watches.tsx";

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

/** Most urgent first: firing alerts by severity, then failures, then running, then the rest. */
function urgency(s: Scout): number {
  if (s.alerts.firing) return { P0: 0, P1: 1, P2: 2, info: 3 }[s.alerts.severity ?? "info"];
  if (s.enabled && (s.lastRunStatus === "failed" || s.lastRunStatus === "interrupted")) return 4;
  if (s.status !== "idle") return 5;
  if (s.alerts.acknowledged) return 6;
  return s.enabled ? 7 : 8;
}

/** The scout's health in a few words, and how loud to show it. */
function health(s: Scout): { text: string; tone: "live" | "bad" | "quiet" | "ok" } {
  if (s.status === "running") return { text: "Running now", tone: "live" };
  if (s.status === "queued") return { text: "Queued", tone: "live" };
  const failed = s.lastRunStatus === "failed" || s.lastRunStatus === "interrupted";
  if (failed && s.lastRunAt) return { text: `Run ${s.lastRunStatus} ${timeAgo(s.lastRunAt)}`, tone: "bad" };
  if (!s.enabled) return { text: "Paused", tone: "quiet" };
  if (s.lastRunAt) return { text: `Checked ${timeAgo(s.lastRunAt)}`, tone: "ok" };
  return { text: "Not run yet", tone: "quiet" };
}

const HEALTH_TONE = {
  live: "text-primary",
  bad: "text-destructive",
  quiet: "text-muted-foreground",
  ok: "text-muted-foreground",
} as const;

const DOT_TONE = {
  live: "bg-primary animate-pulse motion-reduce:animate-none",
  bad: "bg-destructive",
  quiet: "bg-muted-foreground/40",
  ok: "bg-emerald-500",
} as const;

/** Red when the scout has firing alerts; quiet when they are only acknowledged. */
function AlertFlag({ scout }: { scout: Scout }) {
  const { firing, acknowledged, severity } = scout.alerts;
  if (firing) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-destructive px-2 py-0.5 text-xs font-medium text-white dark:text-background">
        <Siren className="size-3" />
        {severity && severity !== "info" ? `${severity} ` : ""}
        {firing} firing
      </span>
    );
  }
  if (acknowledged) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
        <Siren className="size-3" />
        {acknowledged} acknowledged
      </span>
    );
  }
  return null;
}

function ScoutRow({ scout, onSelect }: { scout: Scout; onSelect: (name: string) => void }) {
  const h = health(scout);
  const alerting = scout.alerts.firing + scout.alerts.acknowledged > 0;
  const runs = scout.triggers.length ? scout.triggers.map(triggerLabel).join(", ") : "Manual only";
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(scout.name)}
        className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-xl px-4 py-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-3 focus-visible:ring-ring/30 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
      >
        <span className={`mt-1.5 size-2.5 rounded-full ${DOT_TONE[h.tone]}`} role="img" aria-label={h.text} />
        <span className="grid min-w-0 gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className={`truncate font-medium ${scout.enabled ? "" : "text-muted-foreground"}`}>{scout.title}</span>
            <AlertFlag scout={scout} />
          </span>
          {alerting && scout.alerts.title ? (
            <span className="truncate text-sm text-ink-soft">{scout.alerts.title}</span>
          ) : scout.lastRunSummary ? (
            <span className="truncate text-sm text-muted-foreground">{scout.lastRunSummary}</span>
          ) : scout.description ? (
            <span className="truncate text-sm text-muted-foreground">{scout.description}</span>
          ) : null}
        </span>
        <span className="col-start-2 flex flex-wrap gap-x-3 text-xs sm:col-start-3 sm:row-start-1 sm:grid sm:justify-items-end sm:gap-0.5">
          <span className={`${HEALTH_TONE[h.tone]} tabular-nums`}>{h.text}</span>
          <span className="text-muted-foreground tabular-nums">
            {scout.enabled && scout.nextRunAt ? `${runs}, next ${clockTime(scout.nextRunAt)}` : runs}
          </span>
          {scout.openWatches > 0 && (
            <span className="text-muted-foreground tabular-nums">
              {scout.openWatches} open watch{scout.openWatches === 1 ? "" : "es"}
              {scout.enabled && scout.nextWakeAt ? `, wakes ${moment(scout.nextWakeAt)}` : ""}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function Notebook({ scout, onSave }: { scout: ScoutDetail; onSave: (bodyMd: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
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
        <Markdown source={scout.notebookMd} blocks={NOTEBOOK_BLOCKS} groups={NOTEBOOK_GROUPS} />
      ) : null}
    </div>
  );
}

/** Open watches in a line each, and a way to every signal the scout tracks. */
function WatchesSummary({ scout }: { scout: ScoutDetail }) {
  const open = scout.watches.filter((w) => w.status === "pending" || w.status === "watching");
  const standing = scout.standing.filter((s) => s.status !== "retired").length;
  if (!open.length && !standing && !scout.watches.length) return null;
  return (
    <section className="grid gap-3">
      <div className="flex items-baseline gap-3">
        <h3 className="text-sm font-medium">Watches</h3>
        <span className="text-xs text-muted-foreground">
          {open.length} open, {standing} standing signal{standing === 1 ? "" : "s"}
        </span>
        <Link
          to={`/scouts/${scout.name}/watches`}
          aria-label="View all watches and signals"
          className="ml-auto shrink-0 text-sm text-primary underline-offset-2 hover:underline"
        >
          View all
        </Link>
      </div>
      {open.length > 0 && (
        <ul className="grid divide-y rounded-2xl border">
          {open.map((w) => (
            <WatchSummaryRow key={w.id} watch={w} />
          ))}
        </ul>
      )}
    </section>
  );
}

export interface ScoutActions {
  toggle: (scout: Scout, enabled: boolean) => Promise<void>;
  run: (scout: Scout) => Promise<void>;
  remove: (scout: Scout) => Promise<void>;
  saveNotebook: (scout: Scout, bodyMd: string) => Promise<void>;
}

function ScoutPane({ scout, actions }: { scout: ScoutDetail; actions: ScoutActions }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busy = scout.status !== "idle";
  const h = health(scout);
  return (
    <article className="grid gap-6 pb-32">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 className="font-heading text-xl font-semibold tracking-tight">{scout.title}</h2>
          <AlertFlag scout={scout} />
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
        <p className="flex flex-wrap items-center gap-x-3 text-sm">
          <span className={HEALTH_TONE[h.tone]}>{h.text}</span>
          <span className="text-muted-foreground">
            {scout.triggers.length ? scout.triggers.map(triggerLabel).join(", ") : "Manual only"}
            {scout.enabled && scout.nextRunAt ? `, next at ${clockTime(scout.nextRunAt)}` : ""}
          </span>
        </p>
        {scout.description && <p className="text-sm text-ink-soft">{scout.description}</p>}
      </header>
      <Notebook scout={scout} onSave={(md) => actions.saveNotebook(scout, md)} />
      <WatchesSummary scout={scout} />
      <section className="grid gap-3">
        <h3 className="text-sm font-medium">Timeline</h3>
        <ScoutTimeline events={scout.timeline} scoutName={scout.name} />
      </section>
      <ScoutChat key={scout.id} scout={scout} />
    </article>
  );
}

export function ScoutsView({
  scouts,
  focus,
  onSelect,
  onBack,
  onCreate,
  actions,
}: {
  scouts: Scout[];
  /** The open scout; null shows the list. */
  focus: ScoutDetail | null;
  onSelect: (name: string) => void;
  onBack: () => void;
  onCreate: () => void;
  actions: ScoutActions;
}) {
  if (focus) {
    return (
      <div className="grid gap-4">
        <BackBar label="Scouts" onBack={onBack} />
        <ScoutPane key={focus.id} scout={focus} actions={actions} />
      </div>
    );
  }
  const sorted = [...scouts].sort((a, b) => urgency(a) - urgency(b) || a.title.localeCompare(b.title));
  const firing = scouts.filter((s) => s.alerts.firing > 0).length;
  const running = scouts.filter((s) => s.status === "running").length;
  return (
    <>
      <PageHeader title="Scouts">
        {firing > 0 && <span className="text-destructive">{firing} alerting</span>}
        {running > 0 && <span>{running} running</span>}
        <Button size="sm" variant="outline" onClick={onCreate}>
          <Plus />
          New scout
        </Button>
      </PageHeader>
      <ol aria-label="Scouts" className="grid divide-y rounded-2xl border">
        {sorted.map((s) => (
          <ScoutRow key={s.id} scout={s} onSelect={onSelect} />
        ))}
      </ol>
    </>
  );
}
