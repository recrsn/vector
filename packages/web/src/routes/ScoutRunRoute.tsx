import type { ScoutRunDetail } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Button } from "@vector/ui/components/ui/button";
import { clockTime, dayLabel } from "@vector/ui/lib/format.ts";
import { Square } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { cancelScoutRun, fetchScoutRun } from "../api.ts";
import { useApp } from "../app-context.ts";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar } from "../views/Inbox.tsx";
import { RunActivity } from "../views/RunActivity.tsx";

const when = (at: string) => `${dayLabel(at)}, ${clockTime(at)}`;

/** `/scouts/:name/runs/:runId`: one run's summary and its full trace. */
export function ScoutRunRoute() {
  const { name = "", runId = "" } = useParams();
  const navigate = useNavigate();
  const { scoutReloads } = useApp();
  const [run, setRun] = useState<ScoutRunDetail | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchScoutRun(name, runId)
      .then((r) => {
        if (!cancelled) setRun(r);
      })
      .catch(() => {
        if (!cancelled) navigate(`/scouts/${name}`, { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [name, runId, scoutReloads, navigate]);

  if (!run) return null;
  const active = run.status === "queued" || run.status === "running";
  const failed = run.status === "failed" || run.status === "interrupted";
  const facts = [
    `Started ${
      run.trigger.kind === "manual"
        ? "by hand"
        : run.trigger.kind === "escalation"
          ? "by a check that escalated"
          : run.trigger.kind === "scheduled"
            ? "by a watch's wake"
            : run.trigger.kind === "feedback"
              ? "by an alert closed as a false alarm"
              : `by ${run.trigger.kind}`
    }`,
    run.tier && run.model ? `${run.tier === "checker" ? "Checker" : "Analyst"} on ${run.model}` : null,
    run.startedAt ? when(run.startedAt) : `Queued ${when(run.queuedAt)}`,
    run.numTurns != null ? `${run.numTurns} turns` : null,
  ].filter(Boolean);

  return (
    <div className="grid gap-5">
      <BackBar label="Scout" onBack={() => navigate(`/scouts/${name}`)} />
      <PageHeader title={active ? "Run in progress" : failed ? `Run ${run.status}` : "Run finished"}>
        {active && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void cancelScoutRun(name, run.id)
                .then(() => toast.success("The run is cancelled."))
                .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
            }
          >
            <Square />
            Cancel run
          </Button>
        )}
      </PageHeader>
      <p className="-mt-3 text-sm text-muted-foreground">{facts.join(", ")}</p>

      {run.error && <p className="rounded-xl border border-destructive/40 px-4 py-3 text-sm whitespace-pre-wrap text-destructive">{run.error}</p>}
      {run.resultText && (
        <section className="grid gap-2">
          <h2 className="text-sm font-medium">Summary</h2>
          <Markdown source={run.resultText} className="text-sm" />
        </section>
      )}
      {run.outputs.itemIds.length > 0 && (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
          <span className="text-muted-foreground">It reported</span>
          {run.outputs.itemIds.map((id) => (
            <Link key={id} to={`/items/${id}`} className="text-primary underline-offset-2 hover:underline">
              {id}
            </Link>
          ))}
        </p>
      )}
      <section className="grid gap-2">
        <h2 className="text-sm font-medium">Trace</h2>
        <RunActivity log={run.log} active={active} hide={run.resultText} />
      </section>
      <p className="text-xs text-muted-foreground">
        Run <span className="font-mono">{run.id}</span>
      </p>
    </div>
  );
}
