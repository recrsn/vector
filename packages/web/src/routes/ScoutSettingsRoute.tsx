import type { Scout } from "@vector/shared";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { fetchScout, updateScout } from "../api.ts";
import { useApp } from "../app-context.ts";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar } from "../views/Inbox.tsx";
import { ScoutForm } from "../views/ScoutForm.tsx";

/** `/scouts/:name/settings`: every setting of one scout, as a form. */
export function ScoutSettingsRoute() {
  const { name } = useParams();
  const navigate = useNavigate();
  const { scoutReloads } = useApp();
  const [scout, setScout] = useState<Scout | null>(null);

  useEffect(() => {
    if (!name) return;
    let cancelled = false;
    fetchScout(name)
      .then((d) => {
        if (!cancelled) setScout(d);
      })
      .catch(() => {
        if (!cancelled) navigate("/scouts", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [name, scoutReloads, navigate]);

  if (!scout) return null;
  return (
    <div className="grid gap-5">
      <BackBar label={scout.title} onBack={() => navigate(`/scouts/${scout.name}`)} />
      <PageHeader title={`${scout.title} settings`} />
      {scout.triggers.some((t) => t.kind === "webhook") && (
        <section className="grid max-w-2xl gap-1.5">
          <h2 className="text-sm font-medium">Webhook trigger</h2>
          <p className="text-xs text-muted-foreground">Call this from another system to start a run. The body reaches the scout.</p>
          <pre className="overflow-x-auto rounded-xl bg-muted p-3 font-mono text-xs">
            {`curl -X POST '${window.location.origin}/api/scouts/${scout.name}/trigger' \\\n  -H 'x-vector-scout-token: ${scout.webhookToken}' \\\n  -H 'content-type: application/json' -d '{"reason":"deploy finished"}'`}
          </pre>
        </section>
      )}
      <ScoutForm
        key={scout.id}
        scout={scout}
        onCancel={() => navigate(`/scouts/${scout.name}`)}
        onSave={async (body) => {
          await updateScout(scout.id, body);
          toast.success("Settings saved.");
          navigate(`/scouts/${scout.name}`);
        }}
      />
    </div>
  );
}
