import type { ItemDetail, VectorItem } from "@vector/shared";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { byUrgency } from "@vector/ui/lib/items.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { fetchItemDetail, fetchItems } from "../api.ts";
import { useApp } from "../app-context.ts";
import { isTyping } from "../lib/keys.ts";
import { useStack, useWide } from "../lib/layout.ts";
import { type AlertGroups, AlertsView } from "../views/Alerts.tsx";

const newestFirst = (a: VectorItem, b: VectorItem) => b.updatedAt.localeCompare(a.updatedAt);

/** `/alerts` and `/alerts/:itemId`. Acting on an alert keeps it on screen. */
export function AlertsRoute() {
  const { itemId } = useParams();
  const navigate = useNavigate();
  const { reloads, act } = useApp();
  const [alerts, setAlerts] = useState<VectorItem[] | null>(null);
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const wide = useWide();
  const stack = useStack("/alerts");

  // Every alert, closed ones included; the layout only loads active items.
  useEffect(() => {
    let cancelled = false;
    // One request per status, so old resolved alerts never push out active ones.
    Promise.all(
      (["firing", "acknowledged", "silenced", "resolved"] as const).map((status) =>
        fetchItems({ kind: "alert", status, limit: status === "resolved" ? 100 : 200 }),
      ),
    )
      .then((lists) => {
        if (!cancelled) setAlerts(lists.flat());
      })
      .catch(() => {
        // Keep the last good list; the connection notice covers outages.
      });
    return () => {
      cancelled = true;
    };
  }, [reloads]);

  useEffect(() => {
    if (!itemId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    fetchItemDetail(itemId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) navigate("/alerts", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [itemId, reloads, navigate]);

  const groups = useMemo<AlertGroups>(() => {
    const list = alerts ?? [];
    const by = (status: string) => list.filter((a) => a.status === status);
    return {
      firing: by("firing").sort(byUrgency),
      acknowledged: by("acknowledged").sort(byUrgency),
      silenced: by("silenced").sort(newestFirst),
      resolved: by("resolved").sort(newestFirst),
    };
  }, [alerts]);
  const order = useMemo(
    () => [...groups.firing, ...groups.acknowledged, ...groups.silenced, ...groups.resolved],
    [groups],
  );

  // Side by side, `/alerts` opens the most urgent active alert. Stacked, it is the list.
  useEffect(() => {
    const first = groups.firing[0] ?? groups.acknowledged[0];
    if (wide && !itemId && first) navigate(`/alerts/${first.id}`, { replace: true });
  }, [wide, itemId, groups, navigate]);

  const focus = useMemo(() => {
    if (!itemId) return null;
    const listed = alerts?.find((a) => a.id === itemId);
    if (detail?.id === itemId) return listed ? { ...detail, ...listed } : detail;
    return listed ?? null;
  }, [itemId, alerts, detail]);

  const select = useCallback(
    (id: string) => {
      if (wide) navigate(`/alerts/${id}`, { preventScrollReset: true });
      else stack.open(`/alerts/${id}`, Boolean(itemId));
    },
    [wide, itemId, stack, navigate],
  );

  const onAct = useCallback(
    async (item: VectorItem, action: ItemAction, note?: string) => {
      await act(item, action, note);
    },
    [act],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The answer questionnaire handles its own keys when it has focus.
      if (e.defaultPrevented || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const idx = order.findIndex((a) => a.id === focus?.id);
      if (e.key === "j" || e.key === "k") {
        const next = order[e.key === "j" ? idx + 1 : idx - 1];
        if (next) {
          e.preventDefault();
          select(next.id);
        }
      } else if (/^[1-9]$/.test(e.key)) {
        const target = document.querySelector<HTMLElement>(`[data-action-index="${Number(e.key) - 1}"]`);
        if (target) {
          e.preventDefault();
          // An option in the questionnaire: pick it, as its own shortcut does.
          const choice = target.matches("[data-slot=questionnaire-choice]")
            ? target.querySelector<HTMLInputElement>("input")
            : null;
          if (choice) {
            choice.focus();
            choice.click();
          } else target.focus();
        }
      } else if (e.key === "n") {
        const toggle = document.querySelector<HTMLElement>("[data-note-toggle]");
        if (toggle) {
          e.preventDefault();
          toggle.click();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, focus?.id, select]);

  if (alerts === null) return null;
  return (
    <AlertsView
      groups={groups}
      focus={focus}
      layout={wide ? "split" : itemId ? "detail" : "list"}
      onSelect={select}
      onBack={stack.back}
      onAct={onAct}
    />
  );
}
