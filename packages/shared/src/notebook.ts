import { z } from "zod";

/**
 * Visual blocks a notebook may hold, as fenced code blocks of JSON:
 * ```stats for the current readings, ```signals for graphs of the scout's
 * signals, drawn from their saved numbers, and ```chart for other trends.
 * The web app draws them; anything else in the notebook is Markdown.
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

/** The ids of the signals to graph. */
export const NotebookSignalsSchema = z.array(z.string().min(1)).min(1).max(6);

/** The signal ids that the notebook's ```signals blocks name, in order. */
export function notebookSignalIds(md: string): string[] {
  const ids: string[] = [];
  for (const m of md.matchAll(/```signals\s*\n([\s\S]*?)```/g)) {
    try {
      const parsed = NotebookSignalsSchema.safeParse(JSON.parse(m[1]!));
      if (parsed.success) for (const id of parsed.data) if (!ids.includes(id)) ids.push(id);
    } catch {
      // A broken block shows its error where it is drawn.
    }
  }
  return ids;
}

/** A notebook holds the current status only; history goes to events. */
export const NOTEBOOK_MAX_CHARS = 6000;

export type NotebookStat = z.infer<typeof NotebookStatSchema>;
export type NotebookChart = z.infer<typeof NotebookChartSchema>;

/** How scouts and the setup agent should write the notebook. */
export const NOTEBOOK_FORMAT = `The notebook is the scout's page: the person opens it to see the current status at a glance. It holds the current status only. A timeline below it shows runs, alerts, updates and events: put history there with log_event, and recipes and lessons in memories. Do not add dated sections, update logs or earlier notes. When the status changes, write the whole notebook again with write_notebook. Keep it under ${NOTEBOOK_MAX_CHARS} characters. Use this order:
1. A \`\`\`stats block with the readings that matter now, as JSON: [{"label":"Disk used","value":"82%","hint":"P2 at 85%","tone":"ok"}]. tone is ok, warn or bad.
2. A \`\`\`signals block with the ids of the signals to graph, as JSON: ["sig_1a2b","sig_3c4d"]. Vector draws each one from the numbers saved with record_checks, with its limit. Name the signals of open watches that read numbers, and standing signals in breach; up to 6.
3. \`\`\`chart blocks only for a trend that is not a signal, as JSON: {"type":"line","title":"Disk used","x":"at","series":[{"key":"disk_pct","label":"Disk used","unit":"%"}],"data":[{"at":"2026-12-18T16:07:00Z","disk_pct":82}],"thresholds":[{"value":85,"label":"P2"}],"yMin":0,"yMax":100}. type is line, area or bar; up to 6 series, all in the same unit and scale. Keep about the last 48 points. Use ISO times for time axes.
4. Short Markdown: what is happening now, what is normal, and what to watch.
Write valid JSON in these blocks. Keep machine data that the person does not need to see in state.`;
