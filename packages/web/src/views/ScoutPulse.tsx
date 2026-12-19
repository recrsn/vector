import { NotebookSignalsSchema, type ScoutChart, type ScoutChecks, type ScoutHistoryCell, type ScoutHistoryState, type ScoutPulse, type ScoutWatchBrief } from "@vector/shared";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@vector/ui/components/ui/chart";
import { clockTime, dayLabel } from "@vector/ui/lib/format.ts";
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { moment } from "./Watches.tsx";

const CELL_TONE: Record<ScoutHistoryState, string> = {
  healthy: "bg-emerald-600 dark:bg-emerald-500",
  needed: "bg-amber-400",
  problem: "bg-destructive",
  idle: "bg-muted-foreground/15",
};

const CELL_TEXT: Record<ScoutHistoryState, string> = {
  healthy: "Healthy",
  needed: "Needed you",
  problem: "Problem caught",
  idle: "Did not run",
};

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function cellWhen(c: ScoutHistoryCell, unit: "hour" | "day"): string {
  const start = new Date(c.start);
  if (unit === "day") return start.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${clockTime(c.start)} to ${clockTime(new Date(start.getTime() + 3_600_000).toISOString())}`;
}

/** What happened in a cell, for its tooltip and screen readers. */
function cellDetail(c: ScoutHistoryCell, unit: "hour" | "day"): string {
  const parts = [
    plural(c.runs, "run"),
    c.failed ? `${c.failed} failed` : null,
    c.alerts ? plural(c.alerts, "alert report") : null,
    c.decisions ? plural(c.decisions, "decision") : null,
    c.regressed ? plural(c.regressed, "regression") : null,
  ].filter(Boolean);
  return `${cellWhen(c, unit)}: ${CELL_TEXT[c.state].toLowerCase()}, ${parts.join(", ")}`;
}

/**
 * One cell per hour or day since the scout was created, oldest on the
 * left. Cells keep a steady width, so a young scout's strip is short.
 */
export function HistoryStrip({ pulse }: { pulse: ScoutPulse }) {
  const { unit, cells } = pulse.history;
  const counts = { healthy: 0, needed: 0, problem: 0 };
  for (const c of cells) if (c.state in counts) counts[c.state as keyof typeof counts] += 1;
  const span = plural(cells.length, unit);
  const label = `Last ${span}: ${counts.healthy} healthy, ${counts.needed} needed you, ${counts.problem} with a problem`;
  const first = cells[0];
  const from = !first ? "" : unit === "hour" ? clockTime(first.start) : cells.length >= 30 ? "30 days ago" : cellWhen(first, "day");
  return (
    <div className="grid gap-1.5">
      <ol aria-label={label} className="flex gap-[3px]">
        {cells.map((c) => (
          <li key={c.start} title={cellDetail(c, unit)} aria-label={cellDetail(c, unit)} className={`h-5 max-w-8 min-w-0 flex-1 rounded-[3px] sm:h-6 ${CELL_TONE[c.state]}`} />
        ))}
      </ol>
      <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
        <span>{unit === "hour" ? `Hourly since ${from}` : `Daily since ${from}`}</span>
        <span>{pulse.healthyPercent === null ? "Not run yet" : `${pulse.healthyPercent}% of ${unit === "hour" ? "hours" : "days"} healthy`}</span>
      </div>
    </div>
  );
}

/** The colours of the history strip. */
export function HistoryLegend() {
  const states: ScoutHistoryState[] = ["healthy", "needed", "problem", "idle"];
  return (
    <ul aria-label="History colours" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {states.map((s) => (
        <li key={s} className="flex items-center gap-1.5">
          <span className={`size-2.5 rounded-full ${CELL_TONE[s]}`} />
          {CELL_TEXT[s]}
        </li>
      ))}
    </ul>
  );
}

export function totalChecks(c: ScoutChecks): number {
  return c.ok + c.breach + c.unknown + c.fresh;
}

/** One segment per signal state, sized by count, with "N of M passing". */
export function CheckBar({ checks, label = "Signals" }: { checks: ScoutChecks; label?: string }) {
  const total = totalChecks(checks);
  const rest = [
    checks.breach ? `${checks.breach} breach` : null,
    checks.unknown ? `${checks.unknown} unknown` : null,
    checks.fresh ? `${checks.fresh} not checked` : null,
  ].filter(Boolean);
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className={`tabular-nums ${checks.breach ? "font-medium text-destructive" : "text-foreground"}`}>
          {total ? `${checks.ok} of ${total} passing` : "None yet"}
        </span>
      </div>
      {total > 0 && (
        <>
          <div role="img" aria-label={`${checks.ok} of ${total} passing${rest.length ? `, ${rest.join(", ")}` : ""}`} className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
            {checks.breach > 0 && <span className="bg-destructive" style={{ flexGrow: checks.breach }} />}
            {checks.unknown > 0 && <span className="bg-amber-400" style={{ flexGrow: checks.unknown }} />}
            {checks.fresh > 0 && <span className="bg-muted-foreground/25" style={{ flexGrow: checks.fresh }} />}
            {checks.ok > 0 && <span className="bg-emerald-600 dark:bg-emerald-500" style={{ flexGrow: checks.ok }} />}
          </div>
          {rest.length > 0 && <span className="text-xs text-muted-foreground">{rest.join(", ")}</span>}
        </>
      )}
    </div>
  );
}

/** Where a watch is: waiting for its subject to ship, or how far into its window. */
export function WatchProgress({ watch, now = Date.now() }: { watch: Pick<ScoutWatchBrief, "status" | "startedAt" | "closesAt">; now?: number }) {
  if (watch.status === "pending" || !watch.startedAt || !watch.closesAt) {
    return <span className="text-xs text-muted-foreground">Waits for the change to ship</span>;
  }
  const start = Date.parse(watch.startedAt);
  const end = Date.parse(watch.closesAt);
  const done = Math.min(1, Math.max(0, (now - start) / Math.max(1, end - start)));
  const closed = now >= end;
  return (
    <div className="grid gap-1">
      <div role="img" aria-label={`${Math.round(done * 100)}% of the window`} className="h-1 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${done * 100}%` }} />
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">
        {closed ? `Window closed ${moment(watch.closesAt)}, verdict due` : `Window closes ${moment(watch.closesAt)}`}
      </span>
    </div>
  );
}

function formatNum(n: number): string {
  return Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2).replace(/\.?0+$/, "");
}

/** A signal's numbers over the last day, against its limit. One of the page's two boxed elements. */
export function SignalChart({ chart }: { chart: ScoutChart }) {
  const { signal, points, watchKey } = chart;
  const unit = signal.unit ?? "";
  const breach = signal.status === "breach";
  const color = breach ? "var(--destructive)" : "var(--chart-1)";
  const config: ChartConfig = { num: { label: signal.name, color } };
  const latest = points.at(-1);
  const data = points.map((p) => ({ at: p.at, num: p.num }));
  return (
    <figure className="grid gap-2 rounded-xl border px-4 py-3">
      <figcaption className="flex items-start justify-between gap-4">
        <span className="grid min-w-0 gap-0.5">
          <span className="truncate text-sm font-medium">{signal.name}</span>
          <span className="truncate text-xs text-muted-foreground">{watchKey ?? "Standing signal"}, last 24 hours</span>
        </span>
        <span className={`shrink-0 text-sm font-semibold tabular-nums ${breach ? "text-destructive" : ""}`}>
          {latest ? `${formatNum(latest.num)}${unit}` : null}
        </span>
      </figcaption>
      {points.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">No numbers in the last 24 hours.</p>
      ) : (
        <ChartContainer config={config} className="aspect-auto h-32 w-full">
          <AreaChart data={data} margin={{ left: 0, right: 4, top: 6, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="2 4" />
            <XAxis dataKey="at" hide />
            <YAxis hide domain={["auto", "auto"]} />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  hideIndicator
                  labelFormatter={(_, payload) => {
                    const at = payload?.[0]?.payload?.at as string | undefined;
                    return at ? `${dayLabel(at)}, ${clockTime(at)}` : "";
                  }}
                  formatter={(value) => (
                    <span className="font-mono font-medium tabular-nums">
                      {formatNum(Number(value))}
                      {unit}
                    </span>
                  )}
                />
              }
            />
            {signal.limit !== null && <ReferenceLine y={signal.limit} ifOverflow="extendDomain" stroke="var(--muted-foreground)" strokeOpacity={0.7} strokeDasharray="4 4" />}
            <Area dataKey="num" type="monotone" stroke="var(--color-num)" fill="var(--color-num)" fillOpacity={0.12} strokeWidth={2} dot={points.length <= 12} />
          </AreaChart>
        </ChartContainer>
      )}
      <div className="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
        <span>{points[0] ? moment(points[0].at) : "24 hours ago"}</span>
        <span>{signal.limit !== null ? `Limit ${formatNum(signal.limit)}${unit}` : "No limit set"}</span>
        <span>Now</span>
      </div>
    </figure>
  );
}

/** A notebook's ```signals block: graphs of the signals it names, drawn from their saved numbers. */
/** Charts are null while they load. */
export function NotebookSignals({ text, charts }: { text: string; charts: ScoutChart[] | null }) {
  let ids: string[] = [];
  try {
    const parsed = NotebookSignalsSchema.safeParse(JSON.parse(text));
    if (parsed.success) ids = parsed.data;
  } catch {
    // Shown below as a broken block.
  }
  if (!ids.length) {
    return <p className="text-xs text-destructive">This signals block must be a JSON list of signal ids, such as ["sig_1a2b"].</p>;
  }
  if (!charts) return null;
  const byId = new Map(charts.map((c) => [c.signal.id, c]));
  const found = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const missing = ids.filter((id) => !byId.has(id));
  return (
    <div className="not-prose grid gap-3">
      {found.length > 0 && (
        <div className={`grid gap-3 ${found.length > 1 ? "md:grid-cols-2" : ""}`}>
          {found.map((c) => (
            <SignalChart key={c.signal.id} chart={c} />
          ))}
        </div>
      )}
      {missing.length > 0 && <p className="text-xs text-muted-foreground">No signal with id {missing.join(", ")}.</p>}
    </div>
  );
}
