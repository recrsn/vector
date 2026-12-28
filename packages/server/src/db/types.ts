import type { McpEventType } from "@vector/shared";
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
  /** Why a person or agent closed the alert, such as false_alarm. */
  reason: string | null;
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
  /** Why a person or agent closed an alert, such as false_alarm. */
  reason: string | null;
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
  event_type: McpEventType;
  item_id: string;
  source: string | null;
  category: string | null;
  payload_json: string;
  created_at: string;
}

export interface McpSubscriptionsTable {
  id: string;
  event_type: McpEventType;
  delivery_mode: "push" | "poll" | "webhook";
  filter_json: string;
  webhook_url: string | null;
  webhook_secret: string | null;
  session_id: string | null;
  last_cursor: number;
  created_at: string;
}

export interface ScoutsTable {
  id: string;
  name: string;
  title: string;
  description: string;
  instructions: string;
  model: string;
  effort: string | null;
  max_turns: number | null;
  max_budget_usd: number | null;
  timeout_minutes: number | null;
  checker_model: string | null;
  cwd: string | null;
  mcp_servers_json: string;
  triggers_json: string;
  webhooks_json: string;
  enabled: number;
  state_json: string;
  notebook_md: string;
  notebook_revision: number;
  webhook_token: string;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScoutRunsTable {
  id: string;
  scout_id: string;
  trigger_kind: string;
  trigger_detail_json: string;
  status: string;
  tier: string | null;
  model: string | null;
  queued_at: string;
  started_at: string | null;
  finished_at: string | null;
  num_turns: number | null;
  cost_usd: number | null;
  result_text: string | null;
  error: string | null;
  outputs_json: string;
  log_json: string;
}

export interface ScoutNotebookRevisionsTable {
  scout_id: string;
  revision: number;
  body_md: string;
  run_id: string | null;
  note: string | null;
  created_at: string;
}

export interface ScoutThreadsTable {
  id: string;
  scout_id: string | null;
  status: string;
  session_started: number;
  cost_usd: number;
  created_at: string;
  updated_at: string;
}

export interface ScoutThreadMessagesTable {
  thread_id: string;
  seq: number;
  role: string;
  text: string;
  data_json: string | null;
  created_at: string;
}

export interface ScoutWatchesTable {
  id: string;
  scout_id: string;
  key: string;
  title: string;
  url: string | null;
  details_md: string;
  status: string;
  window_minutes: number;
  started_at: string | null;
  closes_at: string | null;
  closed_at: string | null;
  verdict_md: string | null;
  check_at: string | null;
  check_reason: string | null;
  wake_handled_at: string | null;
  created_by_json: string;
  created_at: string;
  updated_at: string;
}

export interface ScoutSignalsTable {
  id: string;
  scout_id: string;
  watch_id: string | null;
  key: string;
  name: string;
  request: string;
  recipe_json: string | null;
  expect: string;
  breach_after: Generated<number>;
  unit: string | null;
  limit_value: number | null;
  status: string;
  last_value: string | null;
  last_num: number | null;
  last_note: string | null;
  last_checked_at: string | null;
  requested_by_json: string;
  created_at: string;
  updated_at: string;
}

export interface ScoutObservationsTable {
  id: Generated<number>;
  signal_id: string;
  scout_id: string;
  run_id: string | null;
  at: string;
  status: string;
  value: string | null;
  num: number | null;
  note: string | null;
}

export interface ScoutEventsTable {
  id: string;
  scout_id: string;
  run_id: string | null;
  kind: string;
  title: string;
  body_md: string;
  created_at: string;
}

export interface ScoutMemoriesTable {
  scout_id: string;
  key: string;
  scope: string;
  body: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface TasksTable {
  id: string;
  /** The task's identity: one task per key. */
  key: string;
  title: string;
  goal: string;
  body_md: string | null;
  status: string;
  status_note: string | null;
  owner: string;
  thread_url: string | null;
  links_json: string;
  stale_after_hours: number;
  resume_at: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface TaskPhasesTable {
  task_id: string;
  key: string;
  position: number;
  title: string;
  description: string;
  status: string;
  result: string | null;
  links_json: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface TaskEntriesTable {
  seq: Generated<number>;
  id: string;
  task_id: string;
  changes_json: string;
  note: string | null;
  by: string | null;
  created_at: string;
}

export interface Database {
  tasks: TasksTable;
  task_phases: TaskPhasesTable;
  task_entries: TaskEntriesTable;
  scout_watches: ScoutWatchesTable;
  scout_signals: ScoutSignalsTable;
  scout_observations: ScoutObservationsTable;
  scout_memories: ScoutMemoriesTable;
  scout_events: ScoutEventsTable;
  scout_threads: ScoutThreadsTable;
  scout_thread_messages: ScoutThreadMessagesTable;
  scouts: ScoutsTable;
  scout_runs: ScoutRunsTable;
  scout_notebook_revisions: ScoutNotebookRevisionsTable;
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
export type ScoutRow = Selectable<ScoutsTable>;
export type ScoutRunRow = Selectable<ScoutRunsTable>;
export type ScoutNotebookRevisionRow = Selectable<ScoutNotebookRevisionsTable>;
export type ScoutThreadRow = Selectable<ScoutThreadsTable>;
export type ScoutWatchRow = Selectable<ScoutWatchesTable>;
export type ScoutSignalRow = Selectable<ScoutSignalsTable>;
export type ScoutObservationRow = Selectable<ScoutObservationsTable>;
export type ScoutMemoryRow = Selectable<ScoutMemoriesTable>;
export type TaskRow = Selectable<TasksTable>;
export type TaskPhaseRow = Selectable<TaskPhasesTable>;
export type TaskEntryRow = Selectable<TaskEntriesTable>;
