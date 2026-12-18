import { type NotebookChart, NotebookChartSchema, NotebookStatsSchema } from "@vector/shared";
import type { CodeBlockGroups, CodeBlockRenderers } from "@vector/ui/components/Markdown.tsx";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@vector/ui/components/ui/chart";
import { clockTime, dayLabel } from "@vector/ui/lib/format.ts";
import { cn } from "cn";
import type { ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
// Vector's emerald first, then hues far enough apart to tell series apart.
const COLORS = [
  "var(--chart-2)",
  "oklch(0.685 0.169 237.323)",
  "oklch(0.769 0.188 70.08)",
  "oklch(0.606 0.25 292.717)",
  "oklch(0.645 0.246 16.439)",
  "var(--muted-foreground)",
];

/** Parse a block's JSON against its schema; on failure show the source and why. */
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };
}

function parse<T>(text: string, schema: Schema<T>, render: (value: T) => ReactNode): ReactNode {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return <Broken text={text} reason="This block is not valid JSON." />;
  }
  const result = schema.safeParse(raw);
  return result.success ? render(result.data) : <Broken text={text} reason={result.error.issues[0]?.message ?? "This block has the wrong shape."} />;
}

function Broken({ text, reason }: { text: string; reason: string }) {
  return (
    <div className="grid gap-1">
      <p className="text-xs text-destructive">{reason}</p>
      <pre className="max-h-40 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">{text}</pre>
    </div>
  );
}

const TONE = { ok: "text-foreground", warn: "text-amber-600 dark:text-amber-400", bad: "text-destructive" } as const;

function Stats({ text }: { text: string }) {
  return parse(text, NotebookStatsSchema, (stats) => (
    <dl className="not-prose grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
      {stats.map((s, i) => (
        <div key={i} className="grid content-start gap-0.5 bg-card px-4 py-3">
          <dt className="text-xs text-muted-foreground">{s.label}</dt>
          <dd className={cn("text-xl font-semibold tracking-tight tabular-nums", TONE[s.tone ?? "ok"])}>{s.value}</dd>
          {s.hint && <dd className="text-xs text-muted-foreground">{s.hint}</dd>}
        </div>
      ))}
    </dl>
  ));
}

function tickTime(value: unknown, span: number): string {
  if (typeof value !== "string" || !ISO_TIME.test(value)) return String(value ?? "");
  // Across more than three days, show the day; otherwise the clock time.
  if (span > 3 * 86_400_000) return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return clockTime(value);
}

function Chart({ text }: { text: string }) {
  return parse(text, NotebookChartSchema, (spec) => <ChartView spec={spec} />);
}

function ChartView({ spec }: { spec: NotebookChart }) {
  const config: ChartConfig = Object.fromEntries(
    spec.series.map((s, i) => [s.key, { label: s.label ?? s.key, color: COLORS[i % COLORS.length] }]),
  );
  const unit = (key: string) => spec.series.find((s) => s.key === key)?.unit ?? "";
  const times = spec.data.map((d) => d[spec.x]).filter((v): v is string => typeof v === "string" && ISO_TIME.test(v));
  const span = times.length > 1 ? Date.parse(times.at(-1)!) - Date.parse(times[0]!) : 0;
  const domain: [number | "auto", number | "auto"] = [spec.yMin ?? "auto", spec.yMax ?? "auto"];
  const latest = spec.data.at(-1);

  const axes = (
    <>
      <CartesianGrid vertical={false} />
      <XAxis dataKey={spec.x} tickLine={false} axisLine={false} minTickGap={32} tickMargin={8} tickFormatter={(v) => tickTime(v, span)} />
      <YAxis tickLine={false} axisLine={false} width={44} domain={domain} tickFormatter={(v) => `${v}${spec.series.length === 1 ? unit(spec.series[0]!.key) : ""}`} />
      <ChartTooltip
        content={
          <ChartTooltipContent
            labelFormatter={(_, payload) => {
              const v = payload?.[0]?.payload?.[spec.x];
              return typeof v === "string" && ISO_TIME.test(v) ? `${dayLabel(v)}, ${clockTime(v)}` : String(v ?? "");
            }}
            formatter={(value, name) => (
              <span className="flex w-full justify-between gap-4">
                <span className="text-muted-foreground">{config[String(name)]?.label}</span>
                <span className="font-mono font-medium tabular-nums">
                  {value as ReactNode}
                  {unit(String(name))}
                </span>
              </span>
            )}
          />
        }
      />
      {spec.thresholds?.map((t, i) => (
        <ReferenceLine
          key={i}
          y={t.value}
          stroke="var(--destructive)"
          strokeOpacity={0.6}
          strokeDasharray="4 4"
          label={t.label ? { value: t.label, position: "insideTopRight", fill: "var(--destructive)", fontSize: 11 } : undefined}
        />
      ))}
    </>
  );

  const body =
    spec.type === "bar" ? (
      <BarChart data={spec.data} margin={{ left: 0, right: 8, top: 8 }}>
        {axes}
        {spec.series.map((s) => (
          <Bar key={s.key} dataKey={s.key} fill={`var(--color-${s.key})`} radius={3} stackId={spec.stacked ? "a" : undefined} />
        ))}
      </BarChart>
    ) : spec.type === "area" ? (
      <AreaChart data={spec.data} margin={{ left: 0, right: 8, top: 8 }}>
        {axes}
        {spec.series.map((s) => (
          <Area
            key={s.key}
            dataKey={s.key}
            type="monotone"
            stroke={`var(--color-${s.key})`}
            fill={`var(--color-${s.key})`}
            fillOpacity={0.15}
            strokeWidth={2}
            stackId={spec.stacked ? "a" : undefined}
          />
        ))}
      </AreaChart>
    ) : (
      <LineChart data={spec.data} margin={{ left: 0, right: 8, top: 8 }}>
        {axes}
        {spec.series.map((s) => (
          <Line key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} strokeWidth={2} dot={spec.data.length < 3} />
        ))}
      </LineChart>
    );

  return (
    <figure className="not-prose grid gap-3 rounded-xl border bg-card px-4 py-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="grid gap-0.5">
          {spec.title && <span className="text-sm font-medium text-foreground">{spec.title}</span>}
          {spec.description && <span className="text-xs text-muted-foreground">{spec.description}</span>}
        </span>
        {latest && (
          <span className="flex gap-3 text-xs text-muted-foreground">
            {spec.series.map((s) =>
              latest[s.key] != null ? (
                <span key={s.key} className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: config[s.key]?.color }} />
                  {spec.series.length > 1 && `${config[s.key]?.label} `}
                  <span className="font-medium text-foreground tabular-nums">
                    {latest[s.key]}
                    {s.unit}
                  </span>
                </span>
              ) : null,
            )}
          </span>
        )}
      </figcaption>
      {spec.data.length ? (
        <ChartContainer config={config} className="aspect-auto h-48 w-full">
          {body}
        </ChartContainer>
      ) : (
        <p className="text-sm text-muted-foreground">No points yet.</p>
      )}
    </figure>
  );
}

/** Charts side by side: two to a row, three on wide screens when there are three or more. */
export const NOTEBOOK_GROUPS: CodeBlockGroups = {
  chart: (items) =>
    items.length === 1 ? (
      items
    ) : (
      <div className={cn("grid gap-3 md:grid-cols-2", items.length >= 3 && "xl:grid-cols-3")}>{items}</div>
    ),
};

/** The notebook's visual blocks: ```stats and ```chart. */
export const NOTEBOOK_BLOCKS: CodeBlockRenderers = {
  stats: (text) => <Stats text={text} />,
  chart: (text) => <Chart text={text} />,
};
