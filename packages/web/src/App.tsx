import { type Task, taskStale, type VectorItem } from "@vector/shared";
import { THREAD_STREAM_EVENT } from "./lib/thread-stream.ts";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { byUrgency, itemPath, needsYou, onHold } from "@vector/ui/lib/items.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@vector/ui/components/ui/alert";
import { Button } from "@vector/ui/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@vector/ui/components/ui/empty";
import { Kbd, KbdGroup } from "@vector/ui/components/ui/kbd";
import { Badge } from "@vector/ui/components/ui/badge";
import {
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  navigationMenuTriggerStyle,
} from "@vector/ui/components/ui/navigation-menu";
import { cn } from "cn";
import { Info, Search, WifiOff } from "lucide-react";
import { NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from "react-router";
import { act, fetchActiveItems, fetchTasks } from "./api.ts";
import type { AppContext } from "./app-context.ts";
import { isTyping } from "./lib/keys.ts";
import { type Command, CommandMenu, ShortcutSheet } from "./components/Overlay.tsx";
import { Toaster } from "@vector/ui/components/ui/sonner";
import { toast } from "sonner";
import {
  notificationsOn,
  notificationsSupported,
  notify,
  shouldNotify,
  turnOffNotifications,
  turnOnNotifications,
} from "./lib/notify.ts";

type Theme = "system" | "light" | "dark";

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

/** Header, live data, overlays. Routes render in the outlet. */
export function Layout() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [items, setItems] = useState<VectorItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [scoutReloads, setScoutReloads] = useState(0);
  const [threadReloads, setThreadReloads] = useState(0);
  const [loadedTasks, setLoadedTasks] = useState<Task[] | null>(null);
  const [taskReloads, setTaskReloads] = useState(0);
  const [now, setNow] = useState(Date.now);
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
  const acknowledged = useMemo(
    () => items.filter((i) => i.kind === "alert" && i.status === "acknowledged").sort(byUrgency),
    [items],
  );
  const updates = useMemo(
    () =>
      items
        .filter((i) => i.kind === "update")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [items],
  );

  const reload = useCallback(async () => {
    try {
      const next = await fetchActiveItems();
      setItems(next);
      setLoaded(true);
      setReloads((n) => n + 1);
      return next;
    } catch {
      // Keep the last good state; the connection notice covers outages.
      return null;
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // No event says that a task went quiet, so the clock decides.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const tasks = useMemo(() => loadedTasks?.map((t) => ({ ...t, stale: taskStale(t, now) })) ?? null, [loadedTasks, now]);

  useEffect(() => {
    let cancelled = false;
    fetchTasks()
      .then((next) => {
        if (!cancelled) setLoadedTasks(next);
      })
      .catch(() => {
        // Keep the last good list; the connection notice covers outages.
      });
    return () => {
      cancelled = true;
    };
  }, [taskReloads]);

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
    es.addEventListener("connected", () => {
      onUp();
      // Task changes during an outage have no replay.
      setTaskReloads((n) => n + 1);
    });
    es.onopen = onUp;
    es.onerror = () => {
      clearTimeout(offlineTimer);
      // Brief blips are normal; only mention a lasting outage.
      offlineTimer = setTimeout(() => setOffline(true), 4000);
    };
    es.addEventListener("item.resolved", onChange);
    let scoutDebounce: ReturnType<typeof setTimeout> | undefined;
    const onScout = () => {
      clearTimeout(scoutDebounce);
      scoutDebounce = setTimeout(() => setScoutReloads((n) => n + 1), 250);
    };
    let taskDebounce: ReturnType<typeof setTimeout> | undefined;
    es.addEventListener("task.changed", () => {
      clearTimeout(taskDebounce);
      taskDebounce = setTimeout(() => setTaskReloads((n) => n + 1), 150);
    });
    es.addEventListener("scout.changed", onScout);
    es.addEventListener("scout.deleted", onScout);
    es.addEventListener("thread.changed", () => setThreadReloads((n) => n + 1));
    // Streaming text is frequent; only the open setup thread listens for it.
    es.addEventListener("thread.stream", (event) => {
      window.dispatchEvent(new CustomEvent(THREAD_STREAM_EVENT, { detail: JSON.parse((event as MessageEvent<string>).data) }));
    });
    es.addEventListener("item.updated", (event) => {
      onChange();
      try {
        const change = JSON.parse((event as MessageEvent<string>).data) as {
          item: VectorItem;
          reopened?: boolean;
        };
        if (change.reopened && shouldNotify(change.item)) void notify(change.item);
      } catch {
        // A malformed event only skips the notification.
      }
    });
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
      clearTimeout(scoutDebounce);
      clearTimeout(taskDebounce);
      clearTimeout(offlineTimer);
      es.close();
    };
  }, []);

  const handleAct = useCallback(async (item: VectorItem, action: ItemAction, note?: string) => {
    try {
      await act(item, action.intent, note);
    } catch (err) {
      void reloadRef.current();
      throw err;
    }
    const next = await reloadRef.current();
    toast.success(action.doneLabel, { description: item.title });
    return next;
  }, []);

  const openItem = useCallback(
    (item: VectorItem) => {
      navigate(itemPath(item));
    },
    [navigate],
  );

  // Global keys. Route-specific keys live with their route.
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
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay]);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [
      { id: "go-inbox", label: "Go to Inbox", group: "Actions", run: () => navigate("/") },
      { id: "go-alerts", label: "Go to Alerts", group: "Actions", run: () => navigate("/alerts") },
      { id: "go-updates", label: "Go to Updates", group: "Actions", run: () => navigate("/updates") },
      { id: "go-tasks", label: "Go to Tasks", group: "Actions", run: () => navigate("/tasks") },
      { id: "go-history", label: "Go to History", group: "Actions", run: () => navigate("/history") },
      { id: "go-scouts", label: "Go to Scouts", group: "Actions", run: () => navigate("/scouts") },
      {
        id: "shortcuts",
        label: "Show keyboard shortcuts",
        group: "Actions",
        run: () => setOverlay("shortcuts"),
      },
    ];
    if (notificationsSupported()) {
      list.push(
        notifyOn
          ? {
              id: "notify-off",
              label: "Turn off notifications",
              group: "Actions",
              run: () => {
                turnOffNotifications();
                setNotifyOn(false);
                setNotice("Notifications are off.");
              },
            }
          : {
              id: "notify-on",
              label: "Notify me about urgent items and scout notifications",
              group: "Actions",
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
          group: "Actions",
          run: () => setTheme(t),
        });
      }
    }
    for (const item of [...queue, ...held, ...acknowledged, ...updates]) {
      list.push({ id: `item-${item.id}`, label: item.title, group: "Items", run: () => openItem(item) });
    }
    for (const task of tasks ?? []) {
      list.push({ id: `task-${task.id}`, label: task.title, group: "Items", run: () => navigate(`/tasks/${task.id}`) });
    }
    return list;
  }, [tasks, navigate, theme, setTheme, notifyOn, queue, held, acknowledged, updates, openItem]);

  const tabs = [
    { to: "/", label: "Inbox", count: queue.length, match: (p: string) => p === "/" || p.startsWith("/items") },
    {
      to: "/alerts",
      label: "Alerts",
      count: items.filter((i) => i.kind === "alert" && i.status === "firing").length,
      match: (p: string) => p.startsWith("/alerts"),
    },
    { to: "/updates", label: "Updates", match: (p: string) => p.startsWith("/updates") },
    {
      to: "/tasks",
      label: "Tasks",
      count: tasks?.filter((t) => t.stale).length,
      match: (p: string) => p.startsWith("/tasks"),
    },
    { to: "/scouts", label: "Scouts", match: (p: string) => p.startsWith("/scouts") },
    { to: "/history", label: "History", match: (p: string) => p.startsWith("/history") },
  ];

  const context: AppContext = {
    items,
    queue,
    held,
    updates,
    tasks,
    taskReloads,
    reloads,
    scoutReloads,
    threadReloads,
    reload,
    act: handleAct,
  };

  return (
    <div className="mx-auto min-h-screen max-w-[76rem] px-[max(1rem,env(safe-area-inset-left))] pb-[max(4rem,env(safe-area-inset-bottom))]">
      <header className="flex items-center gap-3 sm:gap-5 pt-[max(1rem,env(safe-area-inset-top))] pb-5">
        <span className="hidden font-display text-lg font-semibold tracking-tight sm:inline">vector</span>
        <NavigationMenu aria-label="Main">
          <NavigationMenuList className="gap-0.5">
            {tabs.map((tab) => {
              const active = tab.match(pathname);
              return (
                <NavigationMenuItem key={tab.to}>
                  <NavigationMenuLink
                    active={active}
                    className={cn(
                      navigationMenuTriggerStyle(),
                      "group/tab h-8 flex-row gap-1.5 bg-transparent px-2 text-muted-foreground sm:px-3 data-active:bg-accent data-active:text-foreground",
                    )}
                    render={
                      <NavLink to={tab.to} aria-current={active ? "page" : undefined} />
                    }
                  >
                    {tab.label}
                    {tab.count ? (
                      <Badge
                        variant="secondary"
                        className="h-5 min-w-5 rounded-full px-1.5 tabular-nums group-data-active/tab:bg-background"
                      >
                        {tab.count}
                      </Badge>
                    ) : null}
                  </NavigationMenuLink>
                </NavigationMenuItem>
              );
            })}
          </NavigationMenuList>
        </NavigationMenu>
        <div className="ml-auto flex items-center gap-3 sm:gap-4">
          {offline && (
            <span role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <WifiOff className="size-4 sm:hidden" aria-hidden />
              <span className="max-sm:sr-only">Reconnecting…</span>
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setOverlay("commands")}
            aria-label="Open commands"
            title="Commands (⌘K). Press ? for shortcuts."
            className="text-muted-foreground max-sm:size-8 max-sm:px-0"
          >
            <Search />
            <KbdGroup className="max-sm:hidden">
              <Kbd>⌘</Kbd>
              <Kbd>K</Kbd>
            </KbdGroup>
          </Button>
        </div>
      </header>

      <main>
        {notice && (
          <Alert role="status" className="settle mb-4 max-w-[48rem]">
            <Info />
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {!loaded ? (
          offline ? (
            <Empty className="settle mt-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <WifiOff />
                </EmptyMedia>
                <EmptyTitle>Vector is not reachable.</EmptyTitle>
                <EmptyDescription>
                  Check that the Vector service is running. This page reconnects on its own.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null
        ) : (
          <Outlet context={context} />
        )}
      </main>
      <ScrollRestoration />

      <Toaster theme={theme} position="top-right" mobileOffset={{ top: "max(16px, env(safe-area-inset-top))" }} />
      <CommandMenu
        open={overlay === "commands"}
        commands={commands}
        onOpenChange={(open) => setOverlay(open ? "commands" : null)}
      />
      <ShortcutSheet
        open={overlay === "shortcuts"}
        onOpenChange={(open) => setOverlay(open ? "shortcuts" : null)}
      />
    </div>
  );
}
