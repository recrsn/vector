import type { ItemDetail, VectorItem } from "@vector/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { act, fetchActiveItems, fetchItemDetail, fetchLedger, type LedgerEntry } from "./api.ts";
import { type Command, CommandMenu, ShortcutSheet } from "./components/Overlay.tsx";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { byUrgency, needsYou, onHold } from "@vector/ui/lib/items.ts";
import {
  notificationsOn,
  notificationsSupported,
  notify,
  shouldNotify,
  turnOffNotifications,
  turnOnNotifications,
} from "./lib/notify.ts";
import { type Done, Inbox } from "./views/Inbox.tsx";
import { History } from "./views/History.tsx";
import { Updates } from "./views/Updates.tsx";

type View = "inbox" | "updates" | "history";
type Theme = "system" | "light" | "dark";

function readUrl(): { view: View; itemId: string | null } {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("view");
  const view: View = raw === "updates" || raw === "history" ? raw : "inbox";
  return { view, itemId: params.get("item") };
}

function writeUrl(view: View, itemId: string | null) {
  const params = new URLSearchParams();
  if (view !== "inbox") params.set("view", view);
  if (itemId) params.set("item", itemId);
  const qs = params.toString();
  window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
}

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem("vector.theme") as Theme | null) ?? "system",
  );
  useEffect(() => {
    if (theme === "system") {
      delete document.documentElement.dataset.theme;
      localStorage.removeItem("vector.theme");
    } else {
      document.documentElement.dataset.theme = theme;
      localStorage.setItem("vector.theme", theme);
    }
  }, [theme]);
  return [theme, setTheme];
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable),
  );
}

export function App() {
  const initial = useMemo(readUrl, []);
  const [view, setView] = useState<View>(initial.view);
  const [items, setItems] = useState<VectorItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  // The item on screen. It stays put until the person acts or moves on, so a
  // live reload never swaps the card under the pointer.
  const [focusId, setFocusId] = useState<string | null>(
    initial.view === "inbox" ? initial.itemId : null,
  );
  const [reloads, setReloads] = useState(0);
  const [openUpdateId, setOpenUpdateId] = useState<string | null>(
    initial.view === "updates" ? initial.itemId : null,
  );
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [offline, setOffline] = useState(false);
  const [overlay, setOverlay] = useState<"commands" | "shortcuts" | null>(null);
  const [theme, setTheme] = useTheme();
  const [notifyOn, setNotifyOn] = useState(notificationsOn);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const queue = useMemo(() => items.filter(needsYou).sort(byUrgency), [items]);
  const held = useMemo(() => items.filter(onHold).sort(byUrgency), [items]);
  const updates = useMemo(
    () =>
      items
        .filter((i) => i.kind === "update")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [items],
  );

  // With nothing on screen, latch the most urgent item.
  useEffect(() => {
    if (loaded && !focusId && queue[0]) setFocusId(queue[0].id);
  }, [loaded, focusId, queue]);

  // Full detail for the item on screen, refreshed on every reload. This also
  // covers items that are closed or outside the active lists.
  useEffect(() => {
    if (!focusId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    fetchItemDetail(focusId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) setFocusId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [focusId, reloads]);

  const focusItem = useMemo(() => {
    if (!focusId) return null;
    const listed = items.find((i) => i.id === focusId);
    if (detail?.id === focusId) return listed ? { ...detail, ...listed } : detail;
    return listed ?? null;
  }, [focusId, items, detail]);
  const closed = Boolean(focusItem && !needsYou(focusItem) && !onHold(focusItem));

  const reload = useCallback(async () => {
    try {
      const next = await fetchActiveItems();
      setItems(next);
      setLoaded(true);
      setReloads((n) => n + 1);
      if (view === "history") setLedger(await fetchLedger());
    } catch {
      // Keep the last good state; the connection notice covers outages.
    }
  }, [view]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Live updates. One connection for the page; handlers read the latest reload.
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    const es = new EventSource("/api/events");
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let offlineTimer: ReturnType<typeof setTimeout> | undefined;
    const onChange = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void reloadRef.current(), 150);
    };
    const onUp = () => {
      clearTimeout(offlineTimer);
      setOffline(false);
    };
    es.addEventListener("connected", onUp);
    es.onopen = onUp;
    es.onerror = () => {
      clearTimeout(offlineTimer);
      // Brief blips are normal; only mention a lasting outage.
      offlineTimer = setTimeout(() => setOffline(true), 4000);
    };
    for (const type of ["item.updated", "item.resolved"]) {
      es.addEventListener(type, onChange);
    }
    es.addEventListener("item.created", (event) => {
      onChange();
      try {
        const { item } = JSON.parse((event as MessageEvent<string>).data) as { item: VectorItem };
        if (shouldNotify(item)) void notify(item);
      } catch {
        // A malformed event only skips the notification.
      }
    });
    return () => {
      clearTimeout(debounce);
      clearTimeout(offlineTimer);
      es.close();
    };
  }, []);

  useEffect(() => {
    writeUrl(
      view,
      view === "inbox" ? (closed ? focusId : null) : view === "updates" ? openUpdateId : null,
    );
  }, [view, closed, focusId, openUpdateId]);

  // The confirmation line fades by itself; clear it so the count returns.
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 5000);
    return () => clearTimeout(timer);
  }, [done]);

  const handleAct = useCallback(
    async (item: VectorItem, action: ItemAction, note?: string) => {
      try {
        await act(item, action.intent, note);
      } catch (err) {
        void reloadRef.current();
        throw err;
      }
      // Reload first, so the next card is picked from the fresh queue.
      await reloadRef.current();
      setDone({ label: action.doneLabel, title: item.title, at: Date.now() });
      if (item.kind !== "update") setFocusId(null);
    },
    [],
  );

  const openItem = useCallback(
    (id: string) => {
      const item = items.find((i) => i.id === id);
      if (item?.kind === "update") {
        setView("updates");
        setOpenUpdateId(id);
        return;
      }
      setView("inbox");
      setDone(null);
      setFocusId(id);
      window.scrollTo({ top: 0 });
    },
    [items],
  );

  const go = useCallback((next: View) => {
    setView(next);
    setDone(null);
    if (next === "inbox") setFocusId(null);
    window.scrollTo({ top: 0 });
  }, []);

  // Keyboard. No single key sends an answer: digits only move focus to a button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOverlay((o) => (o === "commands" ? null : "commands"));
        return;
      }
      if (overlay || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "?") {
        e.preventDefault();
        setOverlay("shortcuts");
        return;
      }
      if (view !== "inbox") return;

      const list = [...queue, ...held];
      const idx = list.findIndex((i) => i.id === focusItem?.id);
      if (e.key === "j" || e.key === "k") {
        const next = list[e.key === "j" ? idx + 1 : idx - 1];
        if (next) {
          e.preventDefault();
          setDone(null);
          setFocusId(next.id);
        }
      } else if (/^[1-9]$/.test(e.key)) {
        const button = document.querySelector<HTMLButtonElement>(
          `[data-action-index="${Number(e.key) - 1}"]`,
        );
        if (button) {
          e.preventDefault();
          button.focus();
        }
      } else if (e.key === "n") {
        const toggle = document.querySelector<HTMLElement>("[data-note-toggle]");
        if (toggle) {
          e.preventDefault();
          toggle.click();
        }
      } else if (e.key === "c") {
        const toggle = document.querySelector<HTMLElement>("[data-context-toggle]");
        if (toggle) {
          e.preventDefault();
          toggle.click();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay, view, queue, held, focusItem?.id]);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [
      { id: "go-inbox", label: "Go to Inbox", run: () => go("inbox") },
      { id: "go-updates", label: "Go to Updates", run: () => go("updates") },
      { id: "go-history", label: "Go to History", run: () => go("history") },
      { id: "shortcuts", label: "Show keyboard shortcuts", run: () => setOverlay("shortcuts") },
    ];
    if (notificationsSupported()) {
      list.push(
        notifyOn
          ? {
              id: "notify-off",
              label: "Turn off notifications",
              run: () => {
                turnOffNotifications();
                setNotifyOn(false);
                setNotice("Notifications are off.");
              },
            }
          : {
              id: "notify-on",
              label: "Notify me about urgent items",
              run: async () => {
                const on = await turnOnNotifications();
                setNotifyOn(on);
                setNotice(
                  on
                    ? "You will get a notification for urgent items while Vector is open in the background."
                    : "Notifications are blocked. Allow them for this site in your browser settings.",
                );
              },
            },
      );
    }
    for (const t of ["system", "light", "dark"] as const) {
      if (t !== theme) {
        list.push({
          id: `theme-${t}`,
          label: t === "system" ? "Match system appearance" : `Use ${t} appearance`,
          run: () => setTheme(t),
        });
      }
    }
    for (const item of [...queue, ...held, ...updates]) {
      list.push({ id: `item-${item.id}`, label: item.title, run: () => openItem(item.id) });
    }
    return list;
  }, [go, theme, setTheme, notifyOn, queue, held, updates, openItem]);

  const tabs: Array<{ id: View; label: string; count?: number }> = [
    { id: "inbox", label: "Inbox", count: queue.length },
    { id: "updates", label: "Updates" },
    { id: "history", label: "History" },
  ];

  return (
    <div className="mx-auto min-h-screen max-w-[76rem] px-[max(1rem,env(safe-area-inset-left))] pb-[max(4rem,env(safe-area-inset-bottom))]">
      <header className="flex items-center gap-5 pt-[max(1rem,env(safe-area-inset-top))] pb-5">
        <span className="font-display text-lg font-semibold tracking-tight">vector</span>
        <nav aria-label="Main" className="flex items-center gap-1">
          {tabs.map((tab) => {
            const active = view === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => go(tab.id)}
                className={`rounded-md px-2.5 py-1 text-sm transition-colors ${
                  active ? "bg-surface text-ink" : "text-muted hover:text-ink"
                }`}
              >
                {tab.label}
                {tab.count ? <span className="ml-1.5 text-muted tabular-nums">{tab.count}</span> : null}
              </button>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-4">
          {offline && <span className="text-sm text-muted">Reconnecting…</span>}
          <button
            type="button"
            onClick={() => setOverlay("commands")}
            className="text-sm text-muted hover:text-ink"
            aria-label="Open commands"
            title="Commands (⌘K). Press ? for shortcuts."
          >
            <span className="kbd">⌘K</span>
          </button>
        </div>
      </header>

      <main>
        {notice && (
          <p role="status" className="settle -mt-2 mb-4 text-sm text-muted">
            {notice}
          </p>
        )}
        {!loaded ? (
          offline ? (
            <div className="settle mt-10">
              <h1 className="font-display text-xl leading-tight font-semibold tracking-tight">
                Vector is not reachable.
              </h1>
              <p className="mt-3 max-w-[52ch] text-ink-soft">
                Check that the Vector service is running. This page reconnects on its own.
              </p>
            </div>
          ) : null
        ) : view === "inbox" ? (
          <Inbox
            queue={queue}
            held={held}
            focus={focusItem}
            closed={closed}
            done={done}
            onSelect={(id) => {
              setDone(null);
              setFocusId(id);
            }}
            onBack={() => setFocusId(null)}
            onAct={handleAct}
          />
        ) : view === "updates" ? (
          <div className="max-w-[48rem]">
            <Updates updates={updates} openId={openUpdateId} onToggle={setOpenUpdateId} onAct={handleAct} />
          </div>
        ) : (
          <div className="max-w-[48rem]">
            <History entries={ledger} onOpen={openItem} />
          </div>
        )}
      </main>

      {overlay === "commands" && <CommandMenu commands={commands} onClose={() => setOverlay(null)} />}
      {overlay === "shortcuts" && <ShortcutSheet onClose={() => setOverlay(null)} />}
    </div>
  );
}
