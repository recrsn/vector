import { nextWake, recipeText, type ScoutObservation, type ScoutRequester, type ScoutSignal, type ScoutWatch } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { clockTime, dayLabel, timeAgo } from "@vector/ui/lib/format.ts";
import { AlarmClock, ExternalLink } from "lucide-react";

/** A time a person reads: the clock alone today, with the day otherwise. */
export function moment(iso: string): string {
  const day = dayLabel(iso);
  return day === "Today" ? clockTime(iso) : `${day}, ${clockTime(iso)}`;
}

const STATUS_TEXT: Record<ScoutSignal["status"], string> = {
  new: "Not checked",
  ok: "OK",
  breach: "Breach",
  unknown: "Unknown",
  retired: "Retired",
};

const STATUS_TONE: Record<ScoutSignal["status"], string> = {
  new: "border-dashed text-muted-foreground",
  ok: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
  breach: "border-destructive bg-destructive text-white dark:text-background",
  unknown: "border-amber-500/50 text-amber-700 dark:text-amber-400",
  retired: "text-muted-foreground line-through",
};

const CELL_TONE: Record<ScoutObservation["status"], string> = {
  ok: "bg-emerald-500",
  breach: "bg-destructive",
  unknown: "bg-amber-500",
};

export function SignalStatus({ status }: { status: ScoutSignal["status"] }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_TONE[status]}`}>
      {STATUS_TEXT[status]}
    </span>
  );
}

/** One cell per check, oldest on the left, so a change of state shows as a change of colour. */
function ResultStrip({ observations }: { observations: ScoutObservation[] }) {
  if (!observations.length) return <span className="text-xs text-muted-foreground">No checks yet</span>;
  const oldestFirst = [...observations].reverse();
  const counts = { ok: 0, breach: 0, unknown: 0 };
  for (const o of observations) counts[o.status] += 1;
  const label = `Last ${observations.length} checks: ${counts.ok} ok, ${counts.breach} breach, ${counts.unknown} unknown`;
  return (
    <span role="img" aria-label={label} className="flex h-4 items-end gap-0.5">
      {oldestFirst.map((o, i) => (
        <span
          // Observations have no id; at plus position is unique.
          key={`${o.at}-${i}`}
          title={`${moment(o.at)}: ${o.status}${o.value ? ` (${o.value})` : ""}`}
          className={`w-1.5 rounded-sm ${CELL_TONE[o.status]} ${o.status === "ok" ? "h-2.5" : "h-4"}`}
        />
      ))}
    </span>
  );
}

function requester(by: ScoutRequester): string | null {
  if (by.kind === "agent" || by.kind === "person") return `Asked by ${by.name ?? `an ${by.kind}`}`;
  if (by.kind === "setup") return "Added in setup";
  return null;
}

/** One signal: its status and latest reading, and the recipe on demand. `source` names where it comes from. */
export function SignalRow({ signal, source }: { signal: ScoutSignal; source?: string }) {
  const asked = requester(signal.requestedBy);
  return (
    <li>
      <details className="group">
        <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2.5 outline-none hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/30 sm:grid-cols-[minmax(0,1fr)_auto_auto] [&::-webkit-details-marker]:hidden">
          <span className="grid min-w-0 gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <SignalStatus status={signal.status} />
              <span className="truncate text-sm">{signal.name}</span>
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {source ? `${source}: ` : ""}
              {signal.lastValue ?? (signal.status === "new" ? "Waiting for its first check" : "No reading")}
              {signal.lastCheckedAt ? `, ${timeAgo(signal.lastCheckedAt)}` : ""}
            </span>
          </span>
          <span className="hidden sm:block">
            <ResultStrip observations={signal.observations ?? []} />
          </span>
          <span className="text-xs text-muted-foreground group-open:hidden">Recipe</span>
          <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
        </summary>
        <dl className="grid gap-2 border-t border-dashed px-4 py-3 text-sm sm:grid-cols-[7rem_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Recipe</dt>
          <dd className="grid min-w-0 gap-1">
            {signal.recipe ? (
              <>
                <span className="text-xs text-muted-foreground">
                  {signal.recipe.kind === "script" ? "Script: Vector runs it on every run" : "MCP calls: the checker makes them"}
                </span>
                <pre className="overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap">{recipeText(signal.recipe)}</pre>
              </>
            ) : (
              <span className="text-muted-foreground">No recipe yet. The next analyst run writes one.</span>
            )}
          </dd>
          {signal.request && (
            <>
              <dt className="text-muted-foreground">Asked for</dt>
              <dd className="whitespace-pre-wrap">{signal.request}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Healthy when</dt>
          <dd>
            {signal.expect || <span className="text-muted-foreground">Not stated</span>}
            {signal.breachAfter > 1 && <span className="text-muted-foreground">. A breach after {signal.breachAfter} in a row.</span>}
          </dd>
          {signal.lastNote && (
            <>
              <dt className="text-muted-foreground">Last note</dt>
              <dd className="whitespace-pre-wrap">{signal.lastNote}</dd>
            </>
          )}
          <dt className="text-muted-foreground sm:hidden">History</dt>
          <dd className="sm:hidden">
            <ResultStrip observations={signal.observations ?? []} />
          </dd>
          {asked && (
            <>
              <dt className="text-muted-foreground">Requested</dt>
              <dd>{asked}</dd>
            </>
          )}
        </dl>
      </details>
    </li>
  );
}

export function SignalList({ signals, empty }: { signals: ScoutSignal[]; empty: string }) {
  const live = signals.filter((s) => s.status !== "retired");
  const retired = signals.length - live.length;
  return (
    <>
      {live.length ? (
        <ul className="grid divide-y">
          {live.map((s) => (
            <SignalRow key={s.id} signal={s} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-sm text-muted-foreground">{empty}</p>
      )}
      {retired > 0 && (
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">
          {retired} retired signal{retired === 1 ? "" : "s"} hidden
        </p>
      )}
    </>
  );
}

const WATCH_STATUS: Record<ScoutWatch["status"], { text: string; tone: string }> = {
  pending: { text: "Waiting to ship", tone: "border-dashed text-muted-foreground" },
  watching: { text: "Watching", tone: "border-primary/50 text-primary" },
  verified: { text: "Verified", tone: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400" },
  regressed: { text: "Regressed", tone: "border-destructive bg-destructive text-white dark:text-background" },
  inconclusive: { text: "Inconclusive", tone: "border-amber-500/50 text-amber-700 dark:text-amber-400" },
  expired: { text: "Expired", tone: "text-muted-foreground" },
  cancelled: { text: "Cancelled", tone: "text-muted-foreground" },
};

export function WatchStatus({ status }: { status: ScoutWatch["status"] }) {
  const s = WATCH_STATUS[status];
  return <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium ${s.tone}`}>{s.text}</span>;
}

/** Where the watch is in its life, in one line. */
function stage(w: ScoutWatch): string {
  if (w.status === "pending") return `Opened ${timeAgo(w.createdAt)}. The window starts when the scout sees it ship.`;
  if (w.status === "watching" && w.closesAt) {
    const hours = w.windowMinutes % 60 === 0 ? `${w.windowMinutes / 60} h` : `${w.windowMinutes} min`;
    return Date.parse(w.closesAt) <= Date.now()
      ? `The ${hours} window closed ${timeAgo(w.closesAt)}.`
      : `Watching for ${hours}, until ${moment(w.closesAt)}.`;
  }
  return w.closedAt ? `Closed ${moment(w.closedAt)}.` : "";
}

/** The next time Vector wakes the scout for this watch. Due wakes stand out. */
export function WakeNote({ watch }: { watch: ScoutWatch }) {
  const wake = nextWake(watch);
  if (!wake) return null;
  return (
    <p className={`flex items-start gap-2 text-sm ${wake.due ? "font-medium text-primary" : "text-ink-soft"}`}>
      <AlarmClock className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        {wake.due ? "Wake due now" : `Wakes the scout ${moment(wake.at)}`}: {wake.reason}
      </span>
    </p>
  );
}

export function WatchCard({ watch }: { watch: ScoutWatch }) {
  const open = watch.status === "pending" || watch.status === "watching";
  const asked = requester(watch.createdBy);
  return (
    <article aria-labelledby={`watch-${watch.id}`} className="grid overflow-hidden rounded-2xl border">
      <header className="grid gap-2 px-4 pt-4 pb-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 id={`watch-${watch.id}`} className="min-w-0 scroll-mt-6 font-medium">
            {watch.url ? (
              <a href={watch.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
                {watch.title}
                <ExternalLink className="size-3.5 text-muted-foreground" aria-label="opens in a new tab" />
              </a>
            ) : (
              watch.title
            )}
          </h3>
          <WatchStatus status={watch.status} />
        </div>
        <p className="text-xs text-muted-foreground">
          <code className="font-mono">{watch.key}</code>
          {asked ? `, ${asked.toLowerCase()}` : ""}
        </p>
        <p className="text-sm text-ink-soft">{stage(watch)}</p>
        {open && <WakeNote watch={watch} />}
        {watch.detailsMd.trim() && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground outline-none hover:text-foreground focus-visible:underline">
              What changed
            </summary>
            <Markdown source={watch.detailsMd} className="mt-2 text-sm" />
          </details>
        )}
        {watch.verdictMd && (
          <div className="grid gap-1 rounded-xl bg-muted/60 px-3 py-2">
            <span className="text-xs text-muted-foreground">Why this verdict</span>
            <Markdown source={watch.verdictMd} className="text-sm" />
          </div>
        )}
      </header>
      <div className="border-t">
        <SignalList signals={watch.signals} empty="No signals yet. The scout adds the ones that prove the change works." />
      </div>
    </article>
  );
}

/** A compact line per open watch, for the scout page. */
export function WatchSummaryRow({ watch }: { watch: ScoutWatch }) {
  const live = watch.signals.filter((s) => s.status !== "retired");
  const breach = live.filter((s) => s.status === "breach").length;
  const wake = nextWake(watch);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5">
      <span className="truncate text-sm">{watch.title}</span>
      <WatchStatus status={watch.status} />
      <span className="col-span-2 truncate text-xs text-muted-foreground">
        {live.length} signal{live.length === 1 ? "" : "s"}
        {breach ? `, ${breach} in breach` : ""}
        {wake ? (wake.due ? ", wake due now" : `, wakes ${moment(wake.at)}`) : ""}
      </span>
    </li>
  );
}
