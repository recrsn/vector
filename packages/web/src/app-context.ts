import type { Task, VectorItem } from "@vector/shared";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { useOutletContext } from "react-router";

/** Shared state the layout hands to every route. */
export interface AppContext {
  items: VectorItem[];
  /** Decisions and alerts that wait on the person, most urgent first. */
  queue: VectorItem[];
  held: VectorItem[];
  updates: VectorItem[];
  /** Null until the first load. `stale` follows the clock. */
  tasks: Task[] | null;
  /** Bumps when any task changes. */
  taskReloads: number;
  /** Bumps on every reload, so routes can refetch their own data. */
  reloads: number;
  /** Bumps when any scout or scout run changes. */
  scoutReloads: number;
  /** Bumps when any setup thread changes. */
  threadReloads: number;
  reload: () => Promise<VectorItem[] | null>;
  /** Sends an action, reloads, and confirms it with a toast. */
  act: (item: VectorItem, action: ItemAction, note?: string) => Promise<VectorItem[] | null>;
}

export function useApp(): AppContext {
  return useOutletContext<AppContext>();
}
