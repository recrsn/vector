import { z } from "zod";

/**
 * Visual blocks a notebook may hold, as fenced code blocks of JSON:
 * ```stats for the current readings and ```chart for trends. The web app
 * draws them; anything else in the notebook is Markdown.
 */
export const NotebookStatSchema = z.object({
  label: z.string(),
  value: z.union([z.string(), z.number()]),
  /** A short note under the value, such as the threshold. */
  hint: z.string().optional(),
  tone: z.enum(["ok", "warn", "bad"]).optional(),
});
export const NotebookStatsSchema = z.array(NotebookStatSchema).min(1).max(12);

export const NotebookChartSchema = z.object({
  type: z.enum(["line", "area", "bar"]).default("line"),
  title: z.string().optional(),
  description: z.string().optional(),
  /** The data key for the x axis. ISO times show as times. */
  x: z.string(),
  series: z
    .array(z.object({ key: z.string(), label: z.string().optional(), unit: z.string().optional() }))
    .min(1)
    .max(6),
  data: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).max(500),
  /** Horizontal lines, such as alert thresholds. */
  thresholds: z.array(z.object({ value: z.number(), label: z.string().optional() })).max(6).optional(),
  yMin: z.number().optional(),
  yMax: z.number().optional(),
  stacked: z.boolean().optional(),
});

export type NotebookStat = z.infer<typeof NotebookStatSchema>;
export type NotebookChart = z.infer<typeof NotebookChartSchema>;

/** How scouts and the setup agent should write the notebook. */
export const NOTEBOOK_FORMAT = `The notebook is the scout's page: the person opens it to see the current state at a glance. Keep it current, not a log; runs, alerts and updates already show in a timeline beside it. Use this order:
1. A \`\`\`stats block with the readings that matter now, as JSON: [{"label":"Disk used","value":"82%","hint":"P2 at 85%","tone":"ok"}]. tone is ok, warn or bad.
2. \`\`\`chart blocks for trends, as JSON: {"type":"line","title":"Disk used","x":"at","series":[{"key":"disk_pct","label":"Disk used","unit":"%"}],"data":[{"at":"2026-12-18T16:07:00Z","disk_pct":82}],"thresholds":[{"value":85,"label":"P2"}],"yMin":0,"yMax":100}. type is line, area or bar; up to 6 series, all in the same unit and scale (make a second chart for a different scale). Append a point each run and keep about the last 48. Use ISO times for time axes.
3. Short Markdown: what is normal, what changed, and what to watch.
Write valid JSON in these blocks. Keep machine data that the person does not need to see in state.`;
