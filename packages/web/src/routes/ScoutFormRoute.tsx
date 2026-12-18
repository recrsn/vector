import type { Scout } from "@vector/shared";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { createScout, fetchScout, updateScout } from "../api.ts";
import { PageHeader } from "../components/PageHeader.tsx";
import { BackBar } from "../views/Inbox.tsx";
import { ScoutForm } from "../views/ScoutForm.tsx";

/** `/scouts/new` and `/scouts/:name/edit`. */
export function ScoutFormRoute() {
  const { name } = useParams();
  const navigate = useNavigate();
  const [scout, setScout] = useState<Scout | null>(null);
  const back = name ? `/scouts/${name}` : "/scouts";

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
  }, [name, navigate]);

  if (name && !scout) return null;
  return (
    <div className="grid gap-5">
      <BackBar label={scout ? scout.title : "Scouts"} onBack={() => navigate(back)} />
      <PageHeader title={scout ? `Edit ${scout.title}` : "New scout"} />
      <ScoutForm
        key={scout?.id ?? "new"}
        scout={scout}
        onCancel={() => navigate(back)}
        onSave={async (body) => {
          if (scout) {
            await updateScout(scout.id, body);
            toast.success("Scout saved.");
            navigate(`/scouts/${scout.name}`);
          } else {
            const created = await createScout(body);
            toast.success(`${created.title} is ready.`);
            navigate(`/scouts/${created.name}`);
          }
        }}
      />
    </div>
  );
}
