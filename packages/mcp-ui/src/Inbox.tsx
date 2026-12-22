import type { App } from "@modelcontextprotocol/ext-apps";
import type { ItemDetail, VectorItem } from "@vector/shared";
import { AlertTimeline } from "@vector/ui/components/AlertTimeline.tsx";
import { InboxRow } from "@vector/ui/components/InboxRow.tsx";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import { Button } from "@vector/ui/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@vector/ui/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@vector/ui/components/ui/input-group";
import { ItemGroup } from "@vector/ui/components/ui/item";
import { Separator } from "@vector/ui/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@vector/ui/components/ui/tabs";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { byUrgency, needsYou } from "@vector/ui/lib/items.ts";
import { ChevronLeft, Inbox as InboxIcon, Minimize2, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { act, hasItem, hasItems, structured } from "./host.ts";

/** How often the inbox re-reads the server. The frame gets no push events. */
const POLL_MS = 20_000;

type Tab = "inbox" | "updates" | "recent";

interface Lists {
  queue: VectorItem[];
  held: VectorItem[];
  working: VectorItem[];
  updates: VectorItem[];
  recent: VectorItem[];
}

const EMPTY: Lists = { queue: [], held: [], working: [], updates: [], recent: [] };

async function list(app: App, args: Record<string, unknown>): Promise<VectorItem[]> {
  const result = await app.callServerTool({ name: "list_items", arguments: args });
  const data = structured(result, hasItems);
  if (!data) throw new Error("Vector did not answer.");
  return data.items;
}

async function loadLists(app: App): Promise<Lists> {
  const [pending, firing, held, working, updates, recent] = await Promise.all([
    list(app, { kind: "decision", status: "pending", limit: 200 }),
    list(app, { kind: "alert", status: "firing", limit: 200 }),
    list(app, { kind: "decision", status: "held", limit: 200 }),
    list(app, { kind: "alert", status: "acknowledged", limit: 200 }),
    list(app, { kind: "update", status: "open", limit: 100 }),
    list(app, { limit: 100 }),
  ]);
  return { queue: [...pending, ...firing].sort(byUrgency), held, working, updates, recent };
}

function useNarrow(): boolean {
  const query = "(max-width: 719px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

function Section({
  title,
  items,
  selectedId,
  onSelect,
}: {
  title?: string;
  items: VectorItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section className="mt-3 first:mt-1">
      {title && (
        <>
          <Separator className="mb-3" />
          <h2 className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {title} · {items.length}
          </h2>
        </>
      )}
      <ItemGroup className="mt-1 gap-0.5">
        {items.map((item) => (
          <InboxRow key={item.id} item={item} selected={item.id === selectedId} onSelect={onSelect} />
        ))}
      </ItemGroup>
    </section>
  );
}

function Nothing({ title, text }: { title: string; text: string }) {
  return (
    <Empty className="border-0 p-6">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <InboxIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/**
 * The full inbox, for hosts that show the view full screen: every list on the
 * left, the chosen item with all its actions on the right.
 */
export function FullInbox({ app, onExit }: { app: App; onExit: (() => void) | null }) {
  const [lists, setLists] = useState<Lists>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("inbox");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<VectorItem[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [reloads, setReloads] = useState(0);
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const narrow = useNarrow();

  const reload = useCallback(async () => {
    setBusy(true);
    try {
      const next = await loadLists(app);
      setLists(next);
      setError(null);
      setReloads((n) => n + 1);
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Vector did not answer.");
      return null;
    } finally {
      setLoaded(true);
      setBusy(false);
    }
  }, [app]);

  // Load now, on a timer while the frame is visible, and each time it shows again.
  useEffect(() => {
    void reload();
    const timer = setInterval(() => document.visibilityState === "visible" && void reload(), POLL_MS);
    const onShow = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [reload]);

  // Search runs on the server, across every kind and status.
  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setResults(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      list(app, { search: text, limit: 100 })
        .then((items) => !cancelled && setResults(items))
        .catch(() => !cancelled && setResults([]));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [app, query, reloads]);

  const shown: VectorItem[] = useMemo(() => {
    if (results) return results;
    if (tab === "updates") return lists.updates;
    if (tab === "recent") return lists.recent;
    return [...lists.queue, ...lists.held, ...lists.working];
  }, [results, tab, lists]);

  // Side by side, open the first item when nothing is chosen.
  useEffect(() => {
    if (!narrow && !selectedId && shown[0]) setSelectedId(shown[0].id);
  }, [narrow, selectedId, shown]);

  // Full detail (with the alert timeline) for the chosen item, fresh on each reload.
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    app
      .callServerTool({ name: "get_item", arguments: { itemId: selectedId } })
      .then((r) => {
        const item = structured(r, hasItem)?.item as ItemDetail | undefined;
        if (!cancelled) setDetail(item ?? null);
      })
      .catch(() => !cancelled && setDetail(null));
    return () => {
      cancelled = true;
    };
  }, [app, selectedId, reloads]);

  const listed = shown.find((i) => i.id === selectedId) ?? null;
  const focus: VectorItem | null = detail?.id === selectedId ? detail : listed;
  const timeline = detail?.id === selectedId ? (detail.timeline ?? []) : [];

  const onAct = useCallback(
    async (item: VectorItem, action: ItemAction, note?: string) => {
      const next = await act(app, item, action.intent, note, (current) => setDetail(current as ItemDetail));
      setDetail(next as ItemDetail);
      const fresh = await reload();
      // In the inbox list, move on to the next thing that needs the person.
      // Elsewhere, stay on the item: the next inbox item is not on screen.
      if (tab !== "inbox" || query.trim()) return;
      const after = (fresh?.queue ?? []).find((i) => i.id !== item.id && needsYou(i));
      setSelectedId(after ? after.id : narrow ? null : item.id);
    },
    [app, reload, narrow, tab, query],
  );

  // Keyboard: j and k move through the list, / goes to search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]");
      if (e.defaultPrevented || typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        search.current?.focus();
        return;
      }
      if (e.key !== "j" && e.key !== "k") return;
      const idx = shown.findIndex((i) => i.id === selectedId);
      const next = shown[e.key === "j" ? idx + 1 : Math.max(idx - 1, 0)];
      if (next) {
        e.preventDefault();
        setSelectedId(next.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, selectedId]);

  const waiting = lists.queue.length;
  const showList = !narrow || !selectedId;
  const showDetail = !narrow || Boolean(selectedId);

  const listPane = (
    <aside aria-label="Inbox lists" className="flex min-h-0 flex-col gap-3">
      <InputGroup>
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput
          ref={search}
          type="search"
          placeholder="Search every item"
          aria-label="Search every item"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
        />
      </InputGroup>
      {!results && (
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList className="w-full">
            <TabsTrigger value="inbox">Inbox{waiting > 0 ? ` · ${waiting}` : ""}</TabsTrigger>
            <TabsTrigger value="updates">Updates</TabsTrigger>
            <TabsTrigger value="recent">Recent</TabsTrigger>
          </TabsList>
        </Tabs>
      )}
      <div role="list" className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
        {results ? (
          results.length > 0 ? (
            <Section items={results} selectedId={selectedId} onSelect={setSelectedId} />
          ) : (
            <Nothing title="No items match." text="Search looks at titles, summaries and sources." />
          )
        ) : tab === "inbox" ? (
          shown.length > 0 ? (
            <>
              <Section items={lists.queue} selectedId={selectedId} onSelect={setSelectedId} />
              <Section title="On hold" items={lists.held} selectedId={selectedId} onSelect={setSelectedId} />
              <Section title="Being worked on" items={lists.working} selectedId={selectedId} onSelect={setSelectedId} />
            </>
          ) : (
            loaded && (
              <Nothing
                title="Nothing needs you right now."
                text="When an agent asks for a decision or an alert starts, it shows up here."
              />
            )
          )
        ) : shown.length > 0 ? (
          <Section items={shown} selectedId={selectedId} onSelect={setSelectedId} />
        ) : (
          loaded && <Nothing title="Nothing here yet." text="Items show up here as agents record them." />
        )}
      </div>
    </aside>
  );

  const detailPane = (
    <section aria-label="Selected item" className="min-h-0 overflow-y-auto pr-1 [scrollbar-width:thin]">
      {narrow && (
        <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)} className="mb-2 -ml-2 text-muted-foreground">
          <ChevronLeft />
          Inbox
        </Button>
      )}
      {focus ? (
        <>
          <ItemCard key={focus.id} item={focus} onAct={onAct} />
          {timeline.length > 1 && (
            <>
              <Separator className="my-5" />
              <AlertTimeline entries={timeline} />
            </>
          )}
        </>
      ) : (
        loaded && <Nothing title="Pick an item." text="Choose an item on the left to see it and act on it." />
      )}
    </section>
  );

  return (
    <div className="flex h-dvh flex-col gap-4 p-4">
      <header className="flex items-center gap-3">
        <h1 className="text-base font-semibold">Inbox</h1>
        <span className="text-sm text-muted-foreground">
          {waiting === 0 ? "Nothing needs you." : waiting === 1 ? "One thing needs you." : `${waiting} things need you.`}
        </span>
        {error && <span className="text-sm text-destructive">{error}</span>}
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" onClick={() => void reload()} disabled={busy} aria-label="Refresh">
            <RefreshCw className={busy ? "animate-spin" : undefined} />
          </Button>
          {onExit && (
            <Button variant="ghost" size="sm" onClick={onExit}>
              <Minimize2 />
              Exit full screen
            </Button>
          )}
        </div>
      </header>
      <div
        className={
          narrow ? "flex min-h-0 flex-1 flex-col" : "grid min-h-0 flex-1 grid-cols-[minmax(17rem,22rem)_auto_minmax(0,1fr)] gap-6"
        }
      >
        {showList && listPane}
        {!narrow && <Separator orientation="vertical" />}
        {showDetail && detailPane}
      </div>
    </div>
  );
}
