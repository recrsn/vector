import type { VectorItem } from "@vector/shared";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ItemCard } from "../components/ItemCard.tsx";
import { byUrgency, needsYou, priority } from "../lib/items.ts";
import { actInHost, extractStructuredPayload, McpAppBridge } from "./bridge.ts";

const bridge = new McpAppBridge();
const VISIBLE = 5;

function InboxWidget() {
  const [items, setItems] = useState<VectorItem[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    void bridge.initialize();
    return bridge.onNotification((method, params) => {
      if (method === "ui/notifications/tool-result") {
        const parsed = extractStructuredPayload<{ items?: VectorItem[] }>(params);
        if (parsed?.items) setItems(parsed.items);
      }
    });
  }, []);

  if (!items) return <p className="p-5 text-sm text-muted">Loading the inbox…</p>;

  const waiting = items.filter(needsYou).sort(byUrgency);
  const shown = showAll ? waiting : waiting.slice(0, VISIBLE);
  const hidden = waiting.length - shown.length;

  return (
    <div className="p-5">
      <p className="text-sm text-muted">
        {waiting.length === 0
          ? "Nothing needs you right now."
          : waiting.length === 1
            ? "One thing needs you."
            : `${waiting.length} things need you.`}
      </p>
      <ul className="mt-3">
        {shown.map((item) => {
          const open = openId === item.id;
          const prio = priority(item.severity);
          return (
            <li key={item.id} className="border-b border-line last:border-b-0">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : item.id)}
                className="flex w-full items-baseline gap-3 py-3 text-left"
              >
                <span className="min-w-0 flex-1 truncate text-ink">{item.title}</span>
                {prio?.urgent && <span className="shrink-0 text-sm text-urgent">{prio.text}</span>}
              </button>
              {open && (
                <div className="pb-5">
                  <ItemCard
                    key={item.id}
                    item={item}
                    compact
                    onAct={async (current, action, note) => {
                      const next = await actInHost(bridge, current, action.intent, note);
                      setItems((prev) => prev?.map((i) => (i.id === next.id ? next : i)) ?? null);
                      setOpenId(null);
                    }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {hidden > 0 && (
        <button type="button" onClick={() => setShowAll(true)} className="link-quiet mt-3 text-sm">
          Show {hidden} more
        </button>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <InboxWidget />
  </StrictMode>,
);
