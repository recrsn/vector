import type { Scout, Severity } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Priority } from "@vector/ui/components/Priority.tsx";
import { Button } from "@vector/ui/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@vector/ui/components/ui/dialog";
import { clockTime, dayLabel, timeAgo } from "@vector/ui/lib/format.ts";
import { cn } from "cn";
import { Power, Settings2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { triggerLabel } from "./Scouts.tsx";

/** The body of one `## heading` section of the instructions, or "". */
export function instructionSection(md: string, heading: RegExp): string {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => /^##\s/.test(l) && heading.test(l.replace(/^##\s+/, "")));
  if (start === -1) return "";
  const end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
}

/** Threshold bullets such as "- P1: CI fails twice", with their severity. */
export function thresholds(md: string): { severity: Severity | null; text: string }[] {
  return instructionSection(md, /^thresholds?\b/i)
    .split("\n")
    .filter((l) => /^\s*[-*]\s+/.test(l))
    .map((l) => {
      const text = l.replace(/^\s*[-*]\s+/, "").replace(/\*\*/g, "");
      const m = text.match(/^(P0|P1|P2|info)\b\s*[:\-–—]?\s*/i);
      if (!m) return { severity: null, text };
      const code = m[1]!.toUpperCase();
      return { severity: (code === "INFO" ? "info" : code) as Severity, text: text.slice(m[0].length) };
    });
}

/**
 * One part of the card. It shows a dashed outline until it has content, and
 * replays a short reveal when its content changes, so the person sees what
 * the agent just saved.
 */
function Part({ label, filled, empty, revision, children }: { label: string; filled: boolean; empty: string; revision: string; children?: ReactNode }) {
  return (
    <section className="grid gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
      {filled ? (
        <div key={revision} className="animate-in fade-in-0 slide-in-from-bottom-1 duration-500 motion-reduce:animate-none">
          {children}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground/80">{empty}</p>
      )}
    </section>
  );
}

/** The steps, folded to a few lines until opened. */
function Steps({ source }: { source: string }) {
  const [open, setOpen] = useState(false);
  const long = source.split("\n").filter((l) => l.trim()).length > 4 || source.length > 360;
  return (
    <div className="grid gap-1">
      <div className={cn("relative", long && !open && "max-h-24 overflow-hidden")}>
        <Markdown source={source} className="text-sm" />
        {long && !open && <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent" />}
      </div>
      {long && (
        <button type="button" className="w-fit text-xs text-primary hover:underline" onClick={() => setOpen((v) => !v)}>
          {open ? "Show less" : "Show all steps"}
        </button>
      )}
    </div>
  );
}

/** The full scout, shown in the Details dialog under its title. */
function ScoutDetails({ scout }: { scout: Scout }) {
  const checks = instructionSection(scout.instructions, /^what to check\b/i) || scout.instructions;
  const rules = thresholds(scout.instructions);
  const runs = scout.triggers.map(triggerLabel);

  return (
    <div className="grid gap-5">
      <Part label="What it checks" filled={Boolean(checks)} empty="The steps it follows on each run." revision={checks}>
        <Steps source={checks} />
      </Part>

      <Part label="When it runs" filled empty="A schedule, a Vector event or a webhook." revision={runs.join("|")}>
        <p className="text-sm">
          {runs.length ? runs.join(", ") : "Only when you start it"}
          {scout.enabled && scout.nextRunAt && (
            <span className="block text-xs text-muted-foreground">
              Next run at {clockTime(scout.nextRunAt)}
              {dayLabel(scout.nextRunAt) === "Today" ? "" : `, ${dayLabel(scout.nextRunAt)}`}
            </span>
          )}
        </p>
      </Part>

      <Part label="What it tells you" filled={rules.length > 0} empty="The thresholds that raise an alert, and how urgent each is." revision={rules.map((r) => r.text).join("|")}>
        <ul className="grid gap-2">
          {rules.map((r, i) => (
            <li key={i} className="flex items-start gap-2 text-sm">
              {r.severity ? <Priority severity={r.severity} className="mt-0.5 shrink-0" /> : <span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground" />}
              <span className="min-w-0">{r.text}</span>
            </li>
          ))}
        </ul>
      </Part>

      {scout.lastRunAt && (
        <Part label="Last run" filled empty="" revision={scout.lastRunId ?? ""}>
          <p className={cn("text-sm", scout.lastRunStatus === "failed" && "text-destructive")}>
            {scout.status !== "idle" ? scout.status : (scout.lastRunStatus ?? "unknown")}, {timeAgo(scout.lastRunAt)}
          </p>
        </Part>
      )}
    </div>
  );
}

/** "Hourly, 9 thresholds, last test passed": the scout in one line. */
function summary(scout: Scout): string {
  const parts = [
    scout.triggers.length ? scout.triggers.map(triggerLabel).join(" and ") : "Runs when you start it",
  ];
  const n = thresholds(scout.instructions).length;
  if (n) parts.push(`${n} ${n === 1 ? "threshold" : "thresholds"}`);
  if (scout.status !== "idle") parts.push(`a run is ${scout.status}`);
  else if (scout.lastRunStatus === "succeeded") parts.push("last run passed");
  else if (scout.lastRunStatus) parts.push(`last run ${scout.lastRunStatus}`);
  return parts.join(", ");
}

/**
 * The scout, docked above the message box: what it is in one line and the
 * one action that matters. It replays a short reveal on every save, so the
 * person sees Claude's changes land. Details open the full card.
 */
export function ScoutDock({ scout, onTurnOn }: { scout: Scout | null; onTurnOn: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  if (!scout) {
    return (
      <p className="rounded-2xl border border-dashed px-4 py-3 text-sm text-muted-foreground">
        Your scout shows here once Claude saves it.
      </p>
    );
  }
  return (
    <>
      <div
        key={scout.updatedAt}
        className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border bg-card px-4 py-3 animate-in fade-in-0 slide-in-from-bottom-1 duration-500 motion-reduce:animate-none"
      >
        <button type="button" onClick={() => setOpen(true)} className="grid min-w-0 flex-1 gap-0.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/30 rounded-lg">
          <span className="flex items-center gap-2">
            <span
              className={cn("size-2 shrink-0 rounded-full", scout.enabled ? "bg-emerald-500" : "bg-muted-foreground/40")}
              role="img"
              aria-label={scout.enabled ? "On" : "Off"}
            />
            <span className="truncate font-medium">{scout.title}</span>
          </span>
          <span className="truncate text-xs text-muted-foreground">{summary(scout)}</span>
        </button>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
            Details
          </Button>
          {scout.enabled ? (
            <Button size="sm" nativeButton={false} render={<Link to={`/scouts/${scout.name}`} />}>
              Open scout
            </Button>
          ) : (
            <Button size="sm" onClick={() => void onTurnOn()}>
              <Power />
              Turn on
            </Button>
          )}
        </div>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{scout.title}</DialogTitle>
            {scout.description && <DialogDescription>{scout.description}</DialogDescription>}
          </DialogHeader>
          <ScoutDetails scout={scout} />
          <DialogFooter>
            <Button variant="ghost" nativeButton={false} render={<Link to={`/scouts/${scout.name}/settings`} />}>
              <Settings2 />
              All settings
            </Button>
            {!scout.enabled && (
              <Button
                onClick={() => {
                  setOpen(false);
                  void onTurnOn();
                }}
              >
                <Power />
                Turn on
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
