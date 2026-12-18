import type { VectorItem } from "@vector/shared";
import { itemPath, needsYou } from "@vector/ui/lib/items.ts";

/**
 * Opt-in desktop notifications for urgent items (P0 and P1 that need the
 * person) and for scout notifications. They fire while Vector is open in a
 * background tab or as an installed app; there is no push server.
 */

const KEY = "vector.notify";

export function notificationsSupported(): boolean {
  return "Notification" in window;
}

export function notificationsOn(): boolean {
  return (
    notificationsSupported() &&
    Notification.permission === "granted" &&
    localStorage.getItem(KEY) === "on"
  );
}

/** Ask for permission. Returns true when notifications are now on. */
export async function turnOnNotifications(): Promise<boolean> {
  if (!notificationsSupported()) return false;
  const permission =
    Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") return false;
  localStorage.setItem(KEY, "on");
  return true;
}

export function turnOffNotifications(): void {
  localStorage.removeItem(KEY);
}

/** A scout asked to notify the person with its notify tool. */
function scoutNotification(item: VectorItem): boolean {
  return item.kind === "update" && item.metadata.notify === true;
}

export function shouldNotify(item: VectorItem): boolean {
  return (
    notificationsOn() &&
    document.visibilityState === "hidden" &&
    (scoutNotification(item) || (needsYou(item) && (item.severity === "P0" || item.severity === "P1")))
  );
}

export async function notify(item: VectorItem): Promise<void> {
  const options: NotificationOptions = {
    body: item.summary,
    tag: item.id,
    icon: "/icon-192.png",
    data: { url: itemPath(item) },
  };
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration) {
    await registration.showNotification(item.title, options);
    return;
  }
  const n = new Notification(item.title, options);
  n.onclick = () => {
    window.focus();
    window.location.href = options.data.url;
  };
}
