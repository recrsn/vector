import type { Generated, Selectable } from "kysely";

type Severity = "P0" | "P1" | "P2" | "info";

/** Columns every kind of item has. */
interface ItemColumns {
  id: string;
  category: string;
  status: string;
  severity: Severity;
  title: string;
  summary: string;
  body_md: string | null;
  occurrence_count: number;
  revision: number;
  source: string | null;
  links_json: string;
  metadata_json: string;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
}

export interface DecisionsTable extends ItemColumns {
  dedupe_key: string | null;
  options_json: string;
  multi_select: Generated<number>;
}

export interface AlertsTable extends ItemColumns {
  /** The alert's identity: one alert per key. */
  dedupe_key: string;
  /** When the alert last started firing. */
  fired_at: string;
  resolved_at: string | null;
}

export interface UpdatesTable extends ItemColumns {
  dedupe_key: string | null;
}

export interface AlertTimelineEntriesTable {
  seq: Generated<number>;
  id: string;
  alert_id: string;
  kind: "report" | "edit" | "status";
  actor: "source" | "ui" | "mcp";
  state: "firing" | "resolved" | null;
  status: string;
  previous_status: string | null;
  severity: Severity;
  title: string | null;
  summary: string | null;
  /** Set only when the details changed in this entry. */
  body_md: string | null;
  links_json: Generated<string>;
  metadata_json: Generated<string>;
  changes_json: Generated<string>;
  note: string | null;
  /** Plain repeat reports folded into this entry. */
  repeats: Generated<number>;
  created_at: string;
  /** Time of the last report folded into this entry. */
  last_at: string;
}

/** Read-only view over decisions, alerts and updates. */
export interface AllItemsView extends ItemColumns {
  kind: "decision" | "alert" | "update";
  dedupe_key: string | null;
  options_json: string;
  multi_select: number;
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
  decisions: DecisionsTable;
  alerts: AlertsTable;
  updates: UpdatesTable;
  alert_timeline_entries: AlertTimelineEntriesTable;
  all_items: AllItemsView;
  resolutions: ResolutionsTable;
  item_events: ItemEventsTable;
  mcp_events: McpEventsTable;
  mcp_subscriptions: McpSubscriptionsTable;
}

export type ItemRow = Selectable<AllItemsView>;
export type DecisionRow = Selectable<DecisionsTable>;
export type AlertRow = Selectable<AlertsTable>;
export type UpdateRow = Selectable<UpdatesTable>;
export type AlertTimelineRow = Selectable<AlertTimelineEntriesTable>;
export type ResolutionRow = Selectable<ResolutionsTable>;
export type ItemEventRow = Selectable<ItemEventsTable>;
export type McpEventRow = Selectable<McpEventsTable>;
export type McpSubscriptionRow = Selectable<McpSubscriptionsTable>;
