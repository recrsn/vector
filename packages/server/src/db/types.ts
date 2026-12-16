import type { Generated, Insertable, Selectable, Updateable } from "kysely";

export interface ItemsTable {
  id: string;
  kind: "decision" | "alert" | "update";
  category: string;
  status: string;
  severity: "P0" | "P1" | "P2" | "info";
  title: string;
  summary: string;
  body_md: string | null;
  dedupe_key: string | null;
  occurrence_count: number;
  revision: number;
  source: string | null;
  links_json: string;
  options_json: string;
  multi_select: Generated<number>;
  metadata_json: string;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
}

export interface ResolutionsTable {
  id: string;
  item_id: string;
  action: string;
  option_ids_json: Generated<string>;
  answer: string | null;
  note: string | null;
  resolved_via: "ui" | "mcp";
  metadata_json: string;
  created_at: string;
}

export interface ItemEventsTable {
  id: string;
  item_id: string;
  event_type: string;
  message: string;
  payload_json: string;
  created_at: string;
}

export interface McpEventsTable {
  cursor: Generated<number>;
  event_type: "decision.resolved" | "alert.updated";
  item_id: string;
  source: string | null;
  category: string | null;
  payload_json: string;
  created_at: string;
}

export interface McpSubscriptionsTable {
  id: string;
  event_type: "decision.resolved" | "alert.updated";
  delivery_mode: "push" | "poll" | "webhook";
  filter_json: string;
  webhook_url: string | null;
  webhook_secret: string | null;
  session_id: string | null;
  last_cursor: number;
  created_at: string;
}

export interface Database {
  items: ItemsTable;
  resolutions: ResolutionsTable;
  item_events: ItemEventsTable;
  mcp_events: McpEventsTable;
  mcp_subscriptions: McpSubscriptionsTable;
}

export type ItemRow = Selectable<ItemsTable>;
export type NewItemRow = Insertable<ItemsTable>;
export type ItemUpdateRow = Updateable<ItemsTable>;
export type ResolutionRow = Selectable<ResolutionsTable>;
export type ItemEventRow = Selectable<ItemEventsTable>;
export type McpEventRow = Selectable<McpEventsTable>;
export type McpSubscriptionRow = Selectable<McpSubscriptionsTable>;
