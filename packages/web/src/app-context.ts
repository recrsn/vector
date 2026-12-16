import type { VectorItem } from "@vector/shared";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { useOutletContext } from "react-router";
import type { Done } from "./views/Inbox.tsx";

/** Shared state the layout hands to every route. */
export interface AppContext {
  items: VectorItem[];
  /** Decisions and alerts that wait on the person, most urgent first. */
  queue: VectorItem[];
  held: VectorItem[];
  updates: VectorItem[];
  /** Bumps on every reload, so routes can refetch their own data. */
  reloads: number;
  done: Done | null;
  setDone: (done: Done | null) => void;
  reload: () => Promise<VectorItem[] | null>;
  /** Sends an action, reloads, and shows the confirmation line. */
  act: (item: VectorItem, action: ItemAction, note?: string) => Promise<VectorItem[] | null>;
}

export function useApp(): AppContext {
  return useOutletContext<AppContext>();
}
