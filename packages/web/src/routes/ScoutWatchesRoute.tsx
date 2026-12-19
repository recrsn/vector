import type { ScoutWatchesView } from "@vector/shared";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { fetchScoutWatches } from "../api.ts";
import { useApp } from "../app-context.ts";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar } from "../views/Inbox.tsx";
import { SignalList, WatchCard } from "../views/Watches.tsx";

/** `/scouts/:name/watches`: every subject the scout verifies and every signal it checks. */
export function ScoutWatchesRoute() {
  const { name = "" } = useParams();
  const navigate = useNavigate();
  const { scoutReloads } = useApp();
  const [view, setView] = useState<ScoutWatchesView | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchScoutWatches(name)
      .then((v) => {
        if (!cancelled) setView(v);
      })
      .catch(() => {
        if (!cancelled) navigate(`/scouts/${name}`, { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [name, scoutReloads, navigate]);

  // The watch named in the link only exists once the view loads; scroll to it once.
  const { hash } = useLocation();
  const scrolled = useRef(false);
  useEffect(() => {
    if (!view || !hash || scrolled.current) return;
    scrolled.current = true;
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ block: "start" });
  }, [view, hash]);

  if (!view) return null;
  const open = view.watches.filter((w) => w.status === "pending" || w.status === "watching");
  const closed = view.watches.filter((w) => w.status !== "pending" && w.status !== "watching");
  const standing = view.standing.filter((s) => s.status !== "retired");
  const breach = [...open.flatMap((w) => w.signals), ...standing].filter((s) => s.status === "breach").length;

  return (
    <div className="grid gap-6 pb-24">
      <BackBar label="Scout" onBack={() => navigate(`/scouts/${name}`)} />
      <PageHeader title="Watches and signals">
        {breach > 0 && <span className="text-destructive">{breach} in breach</span>}
        <span>
          {open.length} open, {standing.length} standing
        </span>
      </PageHeader>

      <section aria-labelledby="open-watches" className="grid gap-3">
        <h2 id="open-watches" className="text-sm font-medium">
          Open watches
        </h2>
        {open.length ? (
          open.map((w) => <WatchCard key={w.id} watch={w} />)
        ) : (
          <p className="rounded-2xl border border-dashed px-4 py-6 text-sm text-muted-foreground">
            Nothing to verify right now. Agents ask with track_signal, and the scout opens a watch when it sees a change ship.
          </p>
        )}
      </section>

      <section aria-labelledby="standing-signals" className="grid gap-3">
        <div className="grid gap-0.5">
          <h2 id="standing-signals" className="text-sm font-medium">
            Standing signals
          </h2>
          <p className="text-xs text-muted-foreground">Checked on every run, whatever is shipping.</p>
        </div>
        <div className="overflow-hidden rounded-2xl border">
          <SignalList signals={view.standing} empty="None yet. The scout saves the checks it makes on every run here." />
        </div>
      </section>

      {closed.length > 0 && (
        <section aria-labelledby="closed-watches" className="grid gap-3">
          <h2 id="closed-watches" className="text-sm font-medium">
            Closed
          </h2>
          {closed.map((w) => (
            <WatchCard key={w.id} watch={w} />
          ))}
        </section>
      )}
    </div>
  );
}
