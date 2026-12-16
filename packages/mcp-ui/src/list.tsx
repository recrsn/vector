import type { VectorItem } from "@vector/shared";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import { timeAgo } from "@vector/ui/lib/format.ts";
import { byUrgency, needsYou, outcomeLabel, priority } from "@vector/ui/lib/items.ts";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { act, hasItems, structured, useVectorView } from "./host.ts";
import { Status } from "./Status.tsx";
import "./styles.css";

const VISIBLE = 6;

type Data = { items: VectorItem[] };

function statusLine(total: number, waiting: number): string {
  if (total === 0) return "No items match.";
  const all = total === 1 ? "1 item" : `${total} items`;
  if (waiting === 0) return `${all}. Nothing needs you.`;
  if (waiting === total) return waiting === 1 ? "One thing needs you." : `${waiting} things need you.`;
  return `${all}. ${waiting} need${waiting === 1 ? "s" : ""} you.`;
}

function ListView() {
  const { state, app, setData } = useVectorView<Data>({
    name: "list",
    accept: hasItems,
    // Re-run the same query so a reloaded chat shows the current state.
    refresh: async (a, _data, args) =>
      structured(await a.callServerTool({ name: "list_items", arguments: args }), hasItems),
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  if (state.phase !== "ready") return <Status state={state} />;

  const { items } = state.data;
  // Items that need the person first, most urgent first; the rest keep the order the tool returned.
  const waiting = items.filter(needsYou).sort(byUrgency);
  const rest = items.filter((i) => !needsYou(i));
  const ordered = [...waiting, ...rest];
  const shown = showAll ? ordered : ordered.slice(0, VISIBLE);
  const hidden = ordered.length - shown.length;

  return (
    <div className="p-5">
      <p className="text-sm text-muted">{statusLine(items.length, waiting.length)}</p>
      {shown.length > 0 && (
        <ul className="mt-3">
          {shown.map((item) => {
            const open = openId === item.id;
            const active = needsYou(item);
            const prio = active ? priority(item.severity) : null;
            return (
              <li key={item.id} className="border-b border-line last:border-b-0">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenId(open ? null : item.id)}
                  className="flex w-full items-baseline gap-3 py-3 text-left"
                >
                  <span className={`min-w-0 flex-1 truncate ${active ? "text-ink" : "text-ink-soft"}`}>
                    {item.title}
                  </span>
                  {prio?.urgent ? (
                    <span className="shrink-0 text-sm text-urgent">{prio.text}</span>
                  ) : active ? null : (
                    <span className="shrink-0 text-sm text-muted">
                      {item.kind === "update" ? timeAgo(item.updatedAt) : outcomeLabel(item.status)}
                    </span>
                  )}
                </button>
                {open && (
                  <div className="pb-5">
                    <ItemCard
                      key={item.id}
                      item={item}
                      compact
                      onAct={async (current, action, note) => {
                        if (!app) throw new Error("Not connected to the host.");
                        const replace = (next: VectorItem) =>
                          setData({ items: items.map((i) => (i.id === next.id ? next : i)) });
                        replace(await act(app, current, action.intent, note, replace));
                        setOpenId(null);
                      }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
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
    <ListView />
  </StrictMode>,
);
