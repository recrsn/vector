import { type Task, TASK_PERSON, type TaskDetail, type TaskEntry, type TaskLink, type TaskPhase, type UpdateTaskInput } from "@vector/shared";
import { Body, Links } from "@vector/ui/components/Body.tsx";
import { Alert, AlertDescription, AlertTitle } from "@vector/ui/components/ui/alert";
import { Badge } from "@vector/ui/components/ui/badge";
import { Button } from "@vector/ui/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@vector/ui/components/ui/empty";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@vector/ui/components/ui/item";
import { Label } from "@vector/ui/components/ui/label";
import { Separator } from "@vector/ui/components/ui/separator";
import { Textarea } from "@vector/ui/components/ui/textarea";
import { clockTime, dayLabel, timeAgo } from "@vector/ui/lib/format.ts";
import { cn } from "cn";
import { Check, Circle, CircleDot, CircleSlash, Clock, ListChecks } from "lucide-react";
import { type FormEvent, useState } from "react";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar, type PaneLayout } from "./Inbox.tsx";

export interface TaskGroups {
  /** Open tasks that nobody has kept up to date. */
  stale: Task[];
  in_progress: Task[];
  paused: Task[];
  stopped: Task[];
  completed: Task[];
}

type OnUpdate = (task: Task, patch: UpdateTaskInput, done: string) => Promise<void>;

interface TasksProps {
  groups: TaskGroups;
  focus: TaskDetail | null;
  focusId: string | undefined;
  layout: PaneLayout;
  onSelect: (id: string) => void;
  onBack: () => void;
  onUpdate: OnUpdate;
}

/** Closed tasks shown per group before "Show all". */
const CLOSED_VISIBLE = 8;

const STATUS_LABEL: Record<Task["status"], string> = {
  in_progress: "In progress",
  paused: "Paused",
  stopped: "Stopped early",
  completed: "Completed",
};

const when = (iso: string) => `${dayLabel(iso)}, ${clockTime(iso)}`;

function progress(task: Task): string {
  return `${task.phasesDone} of ${task.phasesTotal} ${task.phasesTotal === 1 ? "phase" : "phases"} done`;
}

function staleText(task: Task): string | null {
  if (!task.stale) return null;
  if (task.stale.reason === "resume_due") return `Was due to resume ${timeAgo(task.stale.since)}`;
  if (task.stale.reason === "paused_long") return `Paused with no resume time, last update ${timeAgo(task.updatedAt)}`;
  return `Last update ${timeAgo(task.updatedAt)}`;
}

/** The line that says where the task is now. */
function whereNow(task: Task): string {
  const phase = task.phases.find((p) => p.key === task.currentPhase);
  if (!phase) return progress(task);
  if (task.status === "stopped") return `Stopped before the end: ${progress(task)}`;
  return `${phase.status === "active" ? "Now" : "Next"}: ${phase.title}`;
}

/** One segment per phase: filled when done, outlined when active, empty when not. */
function PhaseBar({ task }: { task: Task }) {
  return (
    <span className="flex h-1.5 min-w-0 flex-1 gap-0.5" role="img" aria-label={progress(task)}>
      {task.phases.map((p) => (
        <span
          key={p.key}
          className={cn(
            "h-full max-w-10 flex-1 rounded-full",
            p.status === "done"
              ? "bg-primary"
              : p.status === "active" && task.status !== "stopped"
                ? "bg-primary/35"
                : "bg-muted-foreground/20",
          )}
        />
      ))}
    </span>
  );
}

function TaskRow({ task, selected, onSelect }: { task: Task; selected: boolean; onSelect: (id: string) => void }) {
  const closed = task.status === "stopped" || task.status === "completed";
  return (
    <Item
      size="sm"
      variant={selected ? "outline" : "default"}
      className={`w-full rounded-lg px-3 py-2 text-left ${selected ? "bg-accent" : "hover:bg-accent/50"}`}
      render={<button type="button" onClick={() => onSelect(task.id)} aria-current={selected ? "true" : undefined} />}
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="flex w-full items-baseline gap-2">
          <span
            className={`min-w-0 flex-1 truncate ${selected ? "text-foreground" : closed ? "text-muted-foreground" : "text-ink-soft"}`}
          >
            {task.title}
          </span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums" title="Last update">
            {timeAgo(task.updatedAt)}
          </span>
        </ItemTitle>
        <ItemDescription className="line-clamp-1">{whereNow(task)}</ItemDescription>
        <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <PhaseBar task={task} />
          <span className="shrink-0 tabular-nums" aria-hidden>
            {task.phasesDone}/{task.phasesTotal}
          </span>
          <span className="max-w-[45%] truncate">{task.owner}</span>
        </span>
      </ItemContent>
    </Item>
  );
}

function Section({
  id,
  title,
  tasks,
  limit,
  first,
  focusId,
  onSelect,
}: {
  id: string;
  title: string;
  tasks: Task[];
  limit?: number;
  first: boolean;
  focusId: string | undefined;
  onSelect: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = limit && !all ? tasks.slice(0, limit) : tasks;
  return (
    <section aria-labelledby={`tasks-${id}`} className={first ? "mt-1" : "mt-3"}>
      {!first && <Separator className="mb-3" />}
      <h2
        id={`tasks-${id}`}
        className={`px-3 text-xs font-medium tracking-wide uppercase ${id === "stale" ? "text-destructive" : "text-muted-foreground"}`}
      >
        {title} · {tasks.length}
      </h2>
      <ItemGroup className="mt-1 gap-0.5">
        {shown.map((task) => (
          <div key={task.id} role="listitem">
            <TaskRow task={task} selected={task.id === focusId} onSelect={onSelect} />
          </div>
        ))}
      </ItemGroup>
      {limit !== undefined && tasks.length > limit && (
        <Button variant="link" size="sm" onClick={() => setAll((v) => !v)} className="mt-1 h-auto px-3 text-muted-foreground">
          {all ? "Show fewer" : `Show all ${tasks.length}`}
        </Button>
      )}
    </section>
  );
}

/** Vector's own items open in this app. */
function webLinks(links: TaskLink[]): TaskLink[] {
  return links.map((l) => ({ ...l, url: l.url.replace(/^vector:\/\/(items|tasks)\//i, "/$1/") }));
}

function PhaseStep({ phase, task, last }: { phase: TaskPhase; task: Task; last: boolean }) {
  const ended = task.status === "stopped";
  const Icon = phase.status === "done" ? Check : ended ? CircleSlash : phase.status === "active" ? CircleDot : Circle;
  const state =
    phase.status === "done"
      ? `Done ${when(phase.finishedAt!)}`
      : ended
        ? phase.status === "active"
          ? "Started, not finished"
          : "Not started"
        : phase.status === "active"
          ? `${task.status === "paused" ? "Paused" : "In progress"}, started ${timeAgo(phase.startedAt!)}`
          : "Planned";
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!last && <span aria-hidden className="absolute top-6 bottom-0 left-[0.6875rem] w-px bg-border" />}
      <span
        aria-hidden
        className={cn(
          "mt-0.5 flex size-[1.375rem] shrink-0 items-center justify-center rounded-full [&>svg]:size-3.5",
          phase.status === "done"
            ? "bg-primary text-primary-foreground"
            : phase.status === "active" && !ended
              ? "bg-primary/15 text-primary dark:text-foreground"
              : "bg-muted text-muted-foreground",
        )}
      >
        <Icon />
      </span>
      <div className="min-w-0 flex-1">
        <h4 className={`text-sm font-medium ${phase.status === "pending" || ended && phase.status !== "done" ? "text-muted-foreground" : ""}`}>
          {phase.title}
        </h4>
        <p className="text-xs text-muted-foreground">{state}</p>
        {phase.description && <p className="mt-1 max-w-[68ch] text-sm text-pretty text-muted-foreground">{phase.description}</p>}
        {phase.result && <p className="mt-1 max-w-[68ch] text-sm text-pretty whitespace-pre-wrap text-ink-soft">{phase.result}</p>}
        <Links links={webLinks(phase.links)} />
      </div>
    </li>
  );
}

/** What the person can do: end or restart work that its owner left behind. */
function TaskActions({ task, onUpdate }: { task: Task; onUpdate: OnUpdate }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (patch: UpdateTaskInput, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await onUpdate(task, patch, done);
      setAsking(false);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The task was not saved.");
    } finally {
      setBusy(false);
    }
  };

  if (task.status === "completed") return null;
  return (
    <div className="mt-4">
      {asking ? (
        <form
          className="grid max-w-[36rem] gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void send({ status: "stopped", note: note.trim() }, "Stopped");
          }}
        >
          <Label htmlFor="stop-reason">Why does this work end here?</Label>
          <Textarea id="stop-reason" autoFocus required maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !note.trim()}>
              Stop the task
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          {task.status !== "in_progress" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void send({ status: "in_progress" }, "Resumed")}>
              Resume
            </Button>
          )}
          {task.status !== "stopped" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>
              Stop here
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function History({ entries }: { entries: TaskEntry[] }) {
  return (
    <section aria-labelledby="task-history">
      <h3 id="task-history" className="text-sm font-semibold">
        History
      </h3>
      <ol className="mt-3 grid gap-3">
        {entries.map((entry) => (
          <li key={entry.id} className="grid gap-0.5 text-sm">
            <span className="text-xs text-muted-foreground">
              {when(entry.createdAt)}
              {entry.by && `, ${entry.by === TASK_PERSON ? "you" : entry.by}`}
            </span>
            {entry.changes.map((change) => (
              <span key={change}>{change}</span>
            ))}
            {entry.note && <span className="max-w-[68ch] text-pretty whitespace-pre-wrap text-ink-soft">{entry.note}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

function TaskPane({ task, onUpdate }: { task: TaskDetail; onUpdate: OnUpdate }) {
  const stale = staleText(task);
  return (
    <article className="settle">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Badge variant={task.status === "completed" ? "default" : task.status === "in_progress" ? "secondary" : "outline"}>
          {STATUS_LABEL[task.status]}
        </Badge>
        <span>{progress(task)}</span>
      </div>
      <h2 className="mt-2 font-heading text-lg leading-snug font-semibold tracking-tight text-balance">{task.title}</h2>
      <p className="mt-1 max-w-[68ch] text-sm text-pretty text-ink-soft">{task.goal}</p>
      <p className="mt-2 text-sm text-muted-foreground">
        {task.threadUrl ? (
          <a href={task.threadUrl} target="_blank" rel="noreferrer" className="md-link">
            {task.owner}
          </a>
        ) : (
          task.owner
        )}
        {`, started ${timeAgo(task.createdAt)}, last update ${timeAgo(task.updatedAt)}`}
      </p>

      {stale && (
        <Alert variant="destructive" className="mt-4 max-w-[48rem]">
          <Clock />
          <AlertTitle>This task may be forgotten.</AlertTitle>
          <AlertDescription>
            {stale}. {task.phasesTotal - task.phasesDone} of {task.phasesTotal} phases are not done.
          </AlertDescription>
        </Alert>
      )}
      {task.statusNote && (
        <Alert className="mt-4 max-w-[48rem]">
          <CircleSlash />
          <AlertTitle>{task.status === "paused" ? "Why it is paused" : "Why it stopped"}</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap">
            {task.statusNote}
            {task.resumeAt && !stale && `\nResumes ${when(task.resumeAt)}.`}
          </AlertDescription>
        </Alert>
      )}

      <Links links={webLinks(task.links)} />
      <TaskActions key={`${task.id}-${task.status}`} task={task} onUpdate={onUpdate} />

      <Separator className="my-5" />
      <h3 className="text-sm font-semibold">Phases</h3>
      <ol className="mt-3">
        {task.phases.map((phase, i) => (
          <PhaseStep key={phase.key} phase={phase} task={task} last={i === task.phases.length - 1} />
        ))}
      </ol>
      {task.bodyMd && (
        <>
          <Separator className="my-5" />
          <h3 className="text-sm font-semibold">Details</h3>
          <Body source={task.bodyMd} />
        </>
      )}
      <Separator className="my-5" />
      <History entries={task.history} />
    </article>
  );
}

function NoTasks() {
  return (
    <Empty className="settle border-0 p-6">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ListChecks />
        </EmptyMedia>
        <EmptyTitle>No tasks yet.</EmptyTitle>
        <EmptyDescription>Agents track work with several phases here. You see which phase each task is on and what is done.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Every task by state on the left, forgotten ones first; the chosen task on the right. */
export function TasksView({ groups, focus, focusId, layout, onSelect, onBack, onUpdate }: TasksProps) {
  const sections = [
    { id: "stale", title: "Needs a look", tasks: groups.stale },
    { id: "in_progress", title: "In progress", tasks: groups.in_progress },
    { id: "paused", title: "Paused", tasks: groups.paused },
    { id: "stopped", title: "Stopped early", tasks: groups.stopped, limit: CLOSED_VISIBLE },
    { id: "completed", title: "Completed", tasks: groups.completed, limit: CLOSED_VISIBLE },
  ].filter((s) => s.tasks.length > 0);
  const open = groups.stale.length + groups.in_progress.length + groups.paused.length;
  const pane: PaneLayout = layout === "split" && sections.length === 0 ? "list" : layout;

  return (
    <>
      {pane !== "detail" && <PageHeader title="Tasks">{open > 0 && `${open} open`}</PageHeader>}
      <div
        className={
          pane === "split" ? "grid grid-cols-[minmax(17rem,21rem)_auto_minmax(0,1fr)] items-start gap-6" : "flex flex-col gap-5"
        }
      >
        {pane !== "detail" && (
          <aside
            aria-label="Tasks"
            className="lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto lg:[scrollbar-width:none] lg:[&::-webkit-scrollbar]:hidden"
          >
            {sections.map((s, i) => (
              <Section key={s.id} {...s} first={i === 0} focusId={focusId} onSelect={onSelect} />
            ))}
            {sections.length === 0 && <NoTasks />}
          </aside>
        )}
        {pane === "detail" && <BackBar label="Tasks" onBack={onBack} />}
        {pane === "split" && <Separator orientation="vertical" className="hidden self-stretch lg:block" />}
        {pane !== "list" && (
          <section aria-label="Selected task">{focus && <TaskPane key={focus.id} task={focus} onUpdate={onUpdate} />}</section>
        )}
      </div>
    </>
  );
}
