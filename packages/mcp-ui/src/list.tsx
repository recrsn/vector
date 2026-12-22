import type { VectorItem } from "@vector/shared";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import { timeAgo } from "@vector/ui/lib/format.ts";
import { Priority } from "@vector/ui/components/Priority.tsx";
import { byUrgency, needsYou, outcomeLabel } from "@vector/ui/lib/items.ts";
import { Button } from "@vector/ui/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@vector/ui/components/ui/collapsible";
import { Item, ItemActions, ItemContent, ItemGroup, ItemSeparator, ItemTitle } from "@vector/ui/components/ui/item";
import { Maximize2 } from "lucide-react";
import { Fragment, StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { act, hasItems, structured, useVectorView } from "./host.ts";
import { FullInbox } from "./Inbox.tsx";
import { Status } from "./Status.tsx";
import "./styles.css";

const VISIBLE = 8;

/** open_inbox marks its result with view "inbox"; list_items results carry no view. */
type Data = { items: VectorItem[]; view?: "inbox" };

function statusLine(total: number, waiting: number): string {
  if (total === 0) return "No items match.";
  const all = total === 1 ? "1 item" : `${total} items`;
  if (waiting === 0) return `${all}. Nothing needs you.`;
  if (waiting === total) return waiting === 1 ? "One thing needs you." : `${waiting} things need you.`;
  return `${all}. ${waiting} need${waiting === 1 ? "s" : ""} you.`;
}

function ListView() {
  const { state, app, setData, reload, displayMode, modes, requestMode } = useVectorView<Data>({
    name: "list",
    accept: hasItems,
    // Re-run the same tool so a reloaded chat shows the current state.
    refresh: async (a, data, args) =>
      data.view === "inbox"
        ? structured(await a.callServerTool({ name: "open_inbox", arguments: {} }), hasItems)
        : structured(await a.callServerTool({ name: "list_items", arguments: args }), hasItems),
    displayModes: ["inline", "fullscreen"],
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  // The full inbox keeps its own lists. Back inline, re-read this list so it
  // shows what the person did there, also when the host collapses the view.
  const wasFull = useRef(false);
  useEffect(() => {
    if (displayMode === "fullscreen") wasFull.current = true;
    else if (wasFull.current) {
      wasFull.current = false;
      void reload();
    }
  }, [displayMode, reload]);

  if (displayMode === "fullscreen" && app) {
    return <FullInbox app={app} onExit={modes.includes("inline") ? () => void requestMode("inline") : null} />;
  }
  if (state.phase !== "ready") return <Status state={state} />;

  const { items } = state.data;
  // Items that need the person first, most urgent first; the rest keep the order the tool returned.
  const waiting = items.filter(needsYou).sort(byUrgency);
  const rest = items.filter((i) => !needsYou(i));
  const ordered = [...waiting, ...rest];
  const shown = showAll ? ordered : ordered.slice(0, VISIBLE);
  const hidden = ordered.length - shown.length;

  return (
    <div className="p-4">
      <div className="flex items-center gap-2">
        <p className="text-sm text-muted-foreground">{statusLine(items.length, waiting.length)}</p>
        {modes.includes("fullscreen") && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void requestMode("fullscreen")}>
            <Maximize2 />
            Open inbox
          </Button>
        )}
      </div>
      {shown.length > 0 && (
        <ItemGroup className="mt-2">
          {shown.map((item, n) => {
            const open = openId === item.id;
            const active = needsYou(item);
            return (
              <Fragment key={item.id}>
                {n > 0 && <ItemSeparator />}
                <Collapsible open={open} onOpenChange={(o) => setOpenId(o ? item.id : null)} role="listitem">
                  <Item size="sm" className="w-full rounded-md px-2 py-2 text-left hover:bg-accent/50" render={<CollapsibleTrigger />}>
                    <ItemContent className="min-w-0">
                      <ItemTitle className={`w-full ${active ? "" : "font-normal text-ink-soft"}`}>
                        <span className="truncate">{item.title}</span>
                      </ItemTitle>
                    </ItemContent>
                    <ItemActions>
                      {active ? (
                        <Priority severity={item.severity} />
                      ) : (
                        <span className="text-sm text-muted-foreground">
                          {item.kind === "update" ? timeAgo(item.updatedAt) : outcomeLabel(item.status)}
                        </span>
                      )}
                    </ItemActions>
                  </Item>
                  <CollapsibleContent className="px-2 pb-4">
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
                  </CollapsibleContent>
                </Collapsible>
              </Fragment>
            );
          })}
        </ItemGroup>
      )}
      {hidden > 0 && (
        <Button variant="link" size="sm" onClick={() => setShowAll(true)} className="mt-2 h-auto px-2 text-muted-foreground">
          Show {hidden} more
        </Button>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ListView />
  </StrictMode>,
);
