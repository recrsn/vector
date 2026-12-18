import type { Scout, ScoutDetail, ScoutRun, ScoutRunDetail, ScoutRunStatus, ScoutTrigger } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Alert, AlertDescription } from "@vector/ui/components/ui/alert";
import { Badge } from "@vector/ui/components/ui/badge";
import { Button } from "@vector/ui/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@vector/ui/components/ui/empty";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@vector/ui/components/ui/item";
import { Separator } from "@vector/ui/components/ui/separator";
import { Switch } from "@vector/ui/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@vector/ui/components/ui/tabs";
import { Textarea } from "@vector/ui/components/ui/textarea";
import { clockTime, dayLabel, timeAgo } from "@vector/ui/lib/format.ts";
import { ChevronDown, ChevronRight, Pencil, Play, Plus, Radar, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar, type PaneLayout } from "./Inbox.tsx";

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

const RUN_TONE: Record<ScoutRunStatus, string> = {
  queued: "text-muted-foreground",
  running: "text-primary",
  succeeded: "text-muted-foreground",
  failed: "text-destructive",
  cancelled: "text-muted-foreground",
  interrupted: "text-destructive",
};

function StatusDot({ scout }: { scout: Scout }) {
  const color =
    scout.status === "running"
      ? "bg-primary animate-pulse"
      : scout.status === "queued"
        ? "bg-primary/50"
        : scout.lastRunStatus === "failed" || scout.lastRunStatus === "interrupted"
          ? "bg-destructive"
          : scout.enabled
            ? "bg-emerald-500"
            : "bg-muted-foreground/40";
  const label =
    scout.status !== "idle"
      ? scout.status
      : scout.lastRunStatus === "failed"
        ? "last run failed"
        : scout.enabled
          ? "on"
          : "off";
  return <span className={`inline-block size-2 shrink-0 rounded-full ${color}`} title={label} aria-label={label} role="img" />;
}

function ScoutRow({ scout, selected, onSelect }: { scout: Scout; selected: boolean; onSelect: (name: string) => void }) {
  return (
    <Item
      size="sm"
      variant={selected ? "outline" : "default"}
      role="listitem"
      className={`w-full rounded-lg px-3 py-2 text-left ${selected ? "bg-accent" : "hover:bg-accent/50"}`}
      render={<button type="button" aria-current={selected ? "true" : undefined} onClick={() => onSelect(scout.name)} />}
    >
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="w-full">
          <StatusDot scout={scout} />
          <span className={`min-w-0 flex-1 truncate ${scout.enabled ? "text-foreground" : "text-muted-foreground"}`}>
            {scout.title}
          </span>
          {scout.lastRunAt && (
            <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums" title="Last run">
              {timeAgo(scout.lastRunAt)}
            </span>
          )}
        </ItemTitle>
        {scout.description && <ItemDescription className="line-clamp-1">{scout.description}</ItemDescription>}
        <span className="mt-1 flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground">
          {scout.triggers.length ? scout.triggers.map((t, i) => <span key={i}>{triggerLabel(t)}</span>) : <span>Manual only</span>}
        </span>
      </ItemContent>
    </Item>
  );
}

function duration(run: ScoutRun): string | null {
  if (!run.startedAt || !run.finishedAt) return null;
  const sec = Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000);
  return sec < 90 ? `${sec}s` : `${Math.round(sec / 60)} min`;
}

function RunRow({
  scout,
  run,
  loadRun,
  onCancel,
}: {
  scout: Scout;
  run: ScoutRun;
  loadRun: (runId: string) => Promise<ScoutRunDetail>;
  onCancel: (runId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<ScoutRunDetail | null>(null);
  const active = run.status === "queued" || run.status === "running";

  // Refresh the log while the row is open and the run changes.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadRun(run.id)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, run, loadRun]);

  const facts = [
    duration(run),
    run.numTurns !== null ? `${run.numTurns} turns` : null,
    run.costUsd !== null ? `$${run.costUsd.toFixed(3)}` : null,
    run.outputs.itemIds.length ? `${run.outputs.itemIds.length} reported` : null,
    run.outputs.webhooksSent ? `${run.outputs.webhooksSent} webhooks` : null,
    run.outputs.notebookRevisions.length ? "notebook updated" : null,
  ].filter(Boolean);

  return (
    <li className="rounded-xl border">
      <button
        type="button"
        className="flex w-full items-start gap-2 px-3 py-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="mt-0.5 size-4 shrink-0" /> : <ChevronRight className="mt-0.5 size-4 shrink-0" />}
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex items-center gap-2 text-sm">
            <span className={`font-medium ${RUN_TONE[run.status]}`}>{run.status}</span>
            <span className="text-muted-foreground">{run.trigger.kind}</span>
            <span className="ml-auto text-xs text-muted-foreground tabular-nums" title={run.queuedAt}>
              {dayLabel(run.queuedAt)}, {clockTime(run.queuedAt)}
            </span>
          </span>
          {facts.length > 0 && <span className="text-xs text-muted-foreground">{facts.join(" · ")}</span>}
          {!open && (run.resultText || run.error) && (
            <span className="line-clamp-2 text-xs text-ink-soft">{run.error ?? run.resultText}</span>
          )}
        </span>
      </button>
      {open && (
        <div className="grid gap-3 border-t px-3 py-3">
          {active && (
            <Button variant="outline" size="sm" className="w-fit" onClick={() => void onCancel(run.id)}>
              <Square />
              Cancel run
            </Button>
          )}
          {run.error && (
            <Alert variant="destructive">
              <AlertDescription className="whitespace-pre-wrap">{run.error}</AlertDescription>
            </Alert>
          )}
          {run.resultText && <Markdown source={run.resultText} className="text-sm" />}
          {run.outputs.itemIds.length > 0 && (
            <p className="flex flex-wrap gap-2 text-xs">
              {run.outputs.itemIds.map((id) => (
                <Link key={id} to={`/items/${id}`} className="font-mono text-primary underline-offset-2 hover:underline">
                  {id}
                </Link>
              ))}
            </p>
          )}
          <details open={active}>
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
              Activity log{detail ? ` · ${detail.log.length}` : ""}
            </summary>
            <ol className="mt-2 grid gap-1 font-mono text-xs">
              {(detail?.log ?? []).map((entry, i) => (
                <li key={i} className="grid grid-cols-[4.5rem_1fr] gap-2">
                  <span className="text-muted-foreground tabular-nums">{clockTime(entry.at)}</span>
                  <span
                    className={`break-words whitespace-pre-wrap ${
                      entry.type === "error"
                        ? "text-destructive"
                        : entry.type === "tool"
                          ? "text-primary"
                          : entry.type === "system"
                            ? "text-muted-foreground"
                            : "text-ink-soft"
                    }`}
                  >
                    {entry.type === "tool" ? `→ ${entry.text}` : entry.text}
                  </span>
                </li>
              ))}
              {detail && detail.log.length === 0 && <li className="text-muted-foreground">Nothing yet.</li>}
            </ol>
          </details>
          <p className="text-xs text-muted-foreground">
            Run <span className="font-mono">{run.id}</span> of {scout.name}
          </p>
        </div>
      )}
    </li>
  );
}

function NotebookTab({ scout, onSave }: { scout: ScoutDetail; onSave: (bodyMd: string) => Promise<void> }) {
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
        <Markdown source={scout.notebookMd} />
      ) : null}
    </div>
  );
}

function StateTab({ scout, onSave }: { scout: ScoutDetail; onSave: (state: Record<string, unknown>) => Promise<void> }) {
  const pretty = JSON.stringify(scout.state, null, 2);
  const [text, setText] = useState(pretty);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(pretty), [pretty]);
  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">
        The scout's machine memory: cursors, baselines and counters. It reads and writes this on every run.
      </p>
      <Textarea rows={14} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-xs" />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button
        size="sm"
        className="w-fit"
        disabled={text === pretty}
        onClick={async () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            setError("This is not valid JSON.");
            return;
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            setError("The state must be a JSON object.");
            return;
          }
          setError(null);
          await onSave(parsed as Record<string, unknown>);
        }}
      >
        Save state
      </Button>
    </div>
  );
}

function SettingsTab({ scout }: { scout: ScoutDetail }) {
  const triggerUrl = `${window.location.origin}/api/scouts/${scout.name}/trigger`;
  const hasWebhook = scout.triggers.some((t) => t.kind === "webhook");
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-[9rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
  const limits = [
    scout.maxTurns != null ? `${scout.maxTurns} turns` : null,
    scout.timeoutMinutes != null ? `${scout.timeoutMinutes} min` : null,
    scout.maxBudgetUsd != null ? `$${scout.maxBudgetUsd}` : null,
  ].filter(Boolean);
  return (
    <div className="grid gap-4">
      <dl>
        {row("Triggers", scout.triggers.length ? scout.triggers.map(triggerLabel).join(", ") : "Manual only")}
        {row("Next run", scout.nextRunAt ? `${dayLabel(scout.nextRunAt)}, ${clockTime(scout.nextRunAt)}` : "None scheduled")}
        {row("Model", <span className="font-mono">{scout.model}{scout.effort ? ` · ${scout.effort}` : ""}</span>)}
        {row("Limits", limits.length ? `${limits.join(", ")} per run` : "No limits")}
        {row("Working directory", <span className="font-mono">{scout.cwd ?? "Its own folder"}</span>)}
        {row("Webhook targets", scout.webhooks.length ? scout.webhooks.map((w) => w.name).join(", ") : "None")}
        {row("MCP servers", Object.keys(scout.mcpServers).join(", ") || "Your user servers only")}
      </dl>
      {hasWebhook && (
        <div className="grid gap-1.5">
          <h3 className="text-sm font-medium">Webhook trigger</h3>
          <pre className="overflow-x-auto rounded-xl bg-muted p-3 font-mono text-xs">
            {`curl -X POST '${triggerUrl}' \\\n  -H 'x-vector-scout-token: ${scout.webhookToken}' \\\n  -H 'content-type: application/json' -d '{"reason":"deploy finished"}'`}
          </pre>
        </div>
      )}
      <div className="grid gap-1.5">
        <h3 className="text-sm font-medium">Instructions</h3>
        <Markdown source={scout.instructions} className="text-sm" />
      </div>
    </div>
  );
}

export interface ScoutActions {
  toggle: (scout: Scout, enabled: boolean) => Promise<void>;
  run: (scout: Scout) => Promise<void>;
  edit: (scout: Scout) => void;
  remove: (scout: Scout) => Promise<void>;
  cancel: (scout: Scout, runId: string) => Promise<void>;
  loadRun: (scout: Scout, runId: string) => Promise<ScoutRunDetail>;
  saveNotebook: (scout: Scout, bodyMd: string) => Promise<void>;
  saveState: (scout: Scout, state: Record<string, unknown>) => Promise<void>;
}

function ScoutPane({ scout, actions }: { scout: ScoutDetail; actions: ScoutActions }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busy = scout.status !== "idle";
  return (
    <article className="grid gap-4">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-heading text-xl font-semibold tracking-tight">{scout.title}</h2>
          {busy && <Badge variant="secondary">{scout.status}</Badge>}
          <label className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={scout.enabled} onCheckedChange={(on) => void actions.toggle(scout, on)} />
            {scout.enabled ? "On" : "Off"}
          </label>
        </div>
        {scout.description && <p className="text-sm text-ink-soft">{scout.description}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void actions.run(scout)}>
            <Play />
            {busy ? "Run again after this" : "Run now"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => actions.edit(scout)}>
            <Pencil />
            Edit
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
            <Button size="sm" variant="ghost" aria-label="Delete scout" onClick={() => setConfirmDelete(true)}>
              <Trash2 />
            </Button>
          )}
        </div>
      </header>
      <Tabs defaultValue="notebook">
        <TabsList>
          <TabsTrigger value="notebook">Notebook</TabsTrigger>
          <TabsTrigger value="runs">Runs{scout.runs.length ? ` · ${scout.runs.length}` : ""}</TabsTrigger>
          <TabsTrigger value="state">State</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="notebook" className="pt-2">
          <NotebookTab scout={scout} onSave={(md) => actions.saveNotebook(scout, md)} />
        </TabsContent>
        <TabsContent value="runs" className="pt-2">
          {scout.runs.length ? (
            <ol className="grid gap-2">
              {scout.runs.map((run) => (
                <RunRow
                  key={run.id}
                  scout={scout}
                  run={run}
                  loadRun={(runId) => actions.loadRun(scout, runId)}
                  onCancel={(runId) => actions.cancel(scout, runId)}
                />
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">No runs yet.</p>
          )}
        </TabsContent>
        <TabsContent value="state" className="pt-2">
          <StateTab scout={scout} onSave={(state) => actions.saveState(scout, state)} />
        </TabsContent>
        <TabsContent value="settings" className="pt-2">
          <SettingsTab scout={scout} />
        </TabsContent>
      </Tabs>
    </article>
  );
}

function NoScouts({ onCreate }: { onCreate: () => void }) {
  return (
    <Empty className="settle border-0 p-6">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Radar />
        </EmptyMedia>
        <EmptyTitle>No scouts yet.</EmptyTitle>
        <EmptyDescription>
          A scout is an agent that watches something for you. It keeps a notebook and reports through alerts, decisions,
          updates, notifications and webhooks.
        </EmptyDescription>
      </EmptyHeader>
      <Button size="sm" onClick={onCreate}>
        <Plus />
        New scout
      </Button>
    </Empty>
  );
}

export function ScoutsView({
  scouts,
  focus,
  layout,
  onSelect,
  onBack,
  onCreate,
  actions,
}: {
  scouts: Scout[];
  focus: ScoutDetail | null;
  layout: PaneLayout;
  onSelect: (name: string) => void;
  onBack: () => void;
  onCreate: () => void;
  actions: ScoutActions;
}) {
  const pane: PaneLayout = layout === "split" && scouts.length === 0 ? "list" : layout;
  const running = scouts.filter((s) => s.status === "running").length;
  return (
    <>
      {pane !== "detail" && (
        <PageHeader title="Scouts">
          {running > 0 && <span>{running} running</span>}
          {scouts.length > 0 && (
            <Button size="sm" variant="outline" onClick={onCreate}>
              <Plus />
              New scout
            </Button>
          )}
        </PageHeader>
      )}
      <div
        className={
          pane === "split" ? "grid grid-cols-[minmax(17rem,21rem)_auto_minmax(0,1fr)] items-start gap-6" : "flex flex-col gap-5"
        }
      >
        {pane !== "detail" && (
          <aside aria-label="Scouts" className="lg:sticky lg:top-4">
            {scouts.length === 0 ? (
              <NoScouts onCreate={onCreate} />
            ) : (
              <ItemGroup className="gap-0.5">
                {scouts.map((s) => (
                  <ScoutRow key={s.id} scout={s} selected={s.name === focus?.name} onSelect={onSelect} />
                ))}
              </ItemGroup>
            )}
          </aside>
        )}
        {pane === "detail" && <BackBar label="Scouts" onBack={onBack} />}
        {pane === "split" && <Separator orientation="vertical" className="hidden self-stretch lg:block" />}
        {(pane === "split" || pane === "detail") && (
          <section aria-label="Selected scout" className="min-w-0">
            {focus ? <ScoutPane key={focus.id} scout={focus} actions={actions} /> : null}
          </section>
        )}
      </div>
    </>
  );
}
