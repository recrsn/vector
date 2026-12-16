import type { ItemDetail, VectorItem } from "@vector/shared";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { byUrgency, needsYou, onHold } from "@vector/ui/lib/items.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { fetchItemDetail } from "../api.ts";
import { useApp } from "../app-context.ts";
import { isTyping } from "../lib/keys.ts";
import { useStack, useWide } from "../lib/layout.ts";
import { InboxView } from "../views/Inbox.tsx";

/**
 * `/` picks the most urgent item and moves to `/items/:itemId`.
 * The URL names the item on screen, so a live reload never swaps it.
 */
export function InboxRoute() {
  const { itemId } = useParams();
  const navigate = useNavigate();
  const { items, queue, held, reloads, act } = useApp();
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const wide = useWide();
  const stack = useStack("/");

  // Side by side, `/` opens the most urgent item. Stacked, `/` is the list.
  useEffect(() => {
    if (wide && !itemId && queue[0]) navigate(`/items/${queue[0].id}`, { replace: true });
  }, [wide, itemId, queue, navigate]);

  // Full detail for the item on screen, refreshed on every reload. This also
  // covers items that are closed or outside the active lists.
  useEffect(() => {
    if (!itemId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    fetchItemDetail(itemId)
      .then((d) => {
        if (cancelled) return;
        if (d.kind === "update") navigate(`/updates/${d.id}`, { replace: true });
        else setDetail(d);
      })
      .catch(() => {
        if (!cancelled) navigate("/", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [itemId, reloads, navigate]);

  const focus = useMemo(() => {
    if (!itemId) return null;
    const listed = items.find((i) => i.id === itemId);
    if (detail?.id === itemId) return listed ? { ...detail, ...listed } : detail;
    return listed ?? null;
  }, [itemId, items, detail]);
  const closed = Boolean(focus && !needsYou(focus) && !onHold(focus));

  const select = useCallback(
    (id: string) => {
      if (wide) navigate(`/items/${id}`, { preventScrollReset: true });
      else stack.open(`/items/${id}`, Boolean(itemId));
    },
    [wide, itemId, stack, navigate],
  );

  const onAct = useCallback(
    async (item: VectorItem, action: ItemAction, note?: string) => {
      const fresh = await act(item, action, note);
      const next = (fresh ?? []).filter((i) => i.id !== item.id && needsYou(i)).sort(byUrgency)[0];
      if (wide) navigate(next ? `/items/${next.id}` : "/", { replace: true, preventScrollReset: true });
      else if (next) stack.open(`/items/${next.id}`, true);
      else stack.back();
    },
    [wide, stack, act, navigate],
  );

  // Keyboard. No single key sends an answer: digits only move focus to a button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The answer questionnaire handles its own keys when it has focus.
      if (e.defaultPrevented || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const list = [...queue, ...held];
      const idx = list.findIndex((i) => i.id === focus?.id);
      if (e.key === "j" || e.key === "k") {
        const next = list[e.key === "j" ? idx + 1 : idx - 1];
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
  }, [queue, held, focus?.id, select]);

  return (
    <InboxView
      queue={queue}
      held={held}
      focus={focus}
      closed={closed}
      onSelect={select}
      layout={wide ? "split" : itemId ? "detail" : "list"}
      onBack={() => (wide ? navigate("/") : stack.back())}
      onAct={onAct}
    />
  );
}
