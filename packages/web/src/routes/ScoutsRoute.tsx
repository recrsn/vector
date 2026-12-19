import type { Scout, ScoutDetail, ScoutsOverview } from "@vector/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import {
  deleteScout,
  fetchScout,
  fetchScoutCharts,
  fetchScoutPulse,
  fetchScouts,
  fetchScoutsOverview,
  fetchScoutWatches,
  runScoutNow,
  saveScoutNotebook,
  updateScout,
} from "../api.ts";
import { useApp } from "../app-context.ts";
import { useStack } from "../lib/layout.ts";
import { type ScoutActions, type ScoutExtras, ScoutsView } from "../views/Scouts.tsx";

/** Run an action; show a toast for the outcome. */
async function attempt(done: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    toast.success(done);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

/** `/scouts` and `/scouts/:name`. */
export function ScoutsRoute() {
  const { name } = useParams();
  const navigate = useNavigate();
  // Alerts change without a scout change, so item reloads refresh the list too.
  const { scoutReloads, reloads } = useApp();
  const [scouts, setScouts] = useState<Scout[] | null>(null);
  const [detail, setDetail] = useState<ScoutDetail | null>(null);
  const [overview, setOverview] = useState<ScoutsOverview | null>(null);
  const [extras, setExtras] = useState<{ name: string; extras: ScoutExtras } | null>(null);
  const [bump, setBump] = useState(0);
  const refresh = useCallback(() => setBump((n) => n + 1), []);
  const stack = useStack("/scouts");

  useEffect(() => {
    let cancelled = false;
    fetchScouts()
      .then((list) => {
        if (!cancelled) setScouts(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [scoutReloads, reloads, bump]);

  // The overview only serves the list; it reloads with items and scouts.
  useEffect(() => {
    if (name) return;
    let cancelled = false;
    fetchScoutsOverview()
      .then((o) => {
        if (!cancelled) setOverview(o);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [name, scoutReloads, reloads, bump]);

  useEffect(() => {
    if (!name) {
      setExtras(null);
      return;
    }
    let cancelled = false;
    Promise.all([fetchScoutPulse(name), fetchScoutCharts(name), fetchScoutWatches(name)])
      .then(([{ pulse, needsYou }, { charts, notebook }, view]) => {
        if (!cancelled) setExtras({ name, extras: { pulse, needsYou, charts, notebookCharts: notebook, view } });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [name, scoutReloads, reloads, bump]);

  useEffect(() => {
    if (!name) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    fetchScout(name)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) navigate("/scouts", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [name, scoutReloads, bump, navigate]);

  const select = useCallback((next: string) => stack.open(`/scouts/${next}`, false), [stack]);

  const actions = useMemo<ScoutActions>(
    () => ({
      toggle: (scout, enabled) =>
        attempt(enabled ? `${scout.title} is on.` : `${scout.title} is off.`, async () => {
          await updateScout(scout.id, { enabled });
          refresh();
        }),
      run: (scout) =>
        attempt(`${scout.title} will run.`, async () => {
          await runScoutNow(scout.id);
          refresh();
        }),
      remove: (scout) =>
        attempt(`${scout.title} is deleted.`, async () => {
          await deleteScout(scout.id);
          navigate("/scouts", { replace: true });
          refresh();
        }),
      saveNotebook: (scout, bodyMd) =>
        attempt("Notebook saved.", async () => {
          await saveScoutNotebook(scout.id, bodyMd);
          refresh();
        }),
    }),
    [refresh, navigate],
  );

  if (scouts === null) return null;
  // With no scouts, the place to be is making the first one.
  if (scouts.length === 0) return <Navigate to="/scouts/new" replace />;
  const focus = name && detail?.name === name ? detail : null;
  if (name && !focus) return null;
  return (
    <ScoutsView
      scouts={scouts}
      overview={overview}
      focus={focus}
      extras={extras && extras.name === name ? extras.extras : null}
      onSelect={select}
      onBack={stack.back}
      onCreate={() => navigate("/scouts/new")}
      actions={actions}
    />
  );
}
