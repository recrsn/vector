import {
  GetItemInputSchema,
  ListItemsInputSchema,
  MCP_EVENT_TYPES,
  MCP_UI_MIME_TYPE,
  MCP_UI_RESOURCES,
  type McpUiView,
  type McpEventRecord,
  type McpEventType,
  RecordAlertInputSchema,
  RecordDecisionInputSchema,
  RecordUpdateInputSchema,
  ResolveDecisionInputSchema,
  ScoutInputSchema,
  ScoutPatchSchema,
  ScoutTrackSignalInputSchema,
  UpdateItemInputSchema,
  WaitForDecisionInputSchema,
} from "@vector/shared";
import { z } from "zod";
import {
  matchesEventFilter,
  type StoreChangeEvent,
  type SubscriptionFilter,
  VectorError,
  type VectorStore,
} from "../store.ts";
import { scoutDetail, type ScoutServices, trackSignal } from "../scouts/http.ts";
import { callTaskTool, TASK_INSTRUCTIONS, TASK_TOOL_DEFINITIONS } from "../tasks/mcp.ts";
import type { TaskStore } from "../tasks/store.ts";
import { signWebhookPayload } from "../webhook.ts";
import { loadMcpUiHtml } from "./ui-loader.ts";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface McpSession {
  id: string;
  createdAt: number;
  resourceSubscriptions: Set<string>;
  sseControllers: Set<ReadableStreamDefaultController<Uint8Array>>;
}

const SubscribeParamsSchema = z.object({
  eventType: z.enum(MCP_EVENT_TYPES),
  deliveryMode: z.enum(["push", "poll", "webhook"]).default("push"),
  filter: z
    .object({
      itemId: z.string().optional(),
      source: z.string().optional(),
      category: z.string().optional(),
      action: z.string().optional(),
      severity: z.string().optional(),
    })
    .optional(),
  webhookUrl: z.string().url().optional(),
  webhookSecret: z.string().min(8).max(256).optional(),
  afterCursor: z.number().int().min(0).optional(),
});

const PollParamsSchema = z.object({
  subscriptionId: z.string().optional(),
  eventType: z.enum(MCP_EVENT_TYPES).optional(),
  afterCursor: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  filter: z
    .object({
      itemId: z.string().optional(),
      source: z.string().optional(),
      category: z.string().optional(),
      action: z.string().optional(),
      severity: z.string().optional(),
    })
    .optional(),
});

const BODY_MD_DESCRIPTION =
  "Markdown context shown to the person. Supported: headings, paragraphs, **bold**, *italic*, ~~strike~~, `code`, fenced code blocks, bullet, numbered and task lists, block quotes, tables, horizontal rules and http(s)/mailto links. Raw HTML and images are shown as plain text.";

const SUMMARY_DESCRIPTION =
  "The lede, written like straight news. Answer the who, what, where, when, why and how that apply, in 40 words or fewer. Do not cram every fact in: put the rest in bodyMd.";

const SERVER_INSTRUCTIONS = `Vector is where you ask the person for decisions and report alerts and updates.
- When you need a human decision, call record_decision with a short title, a summary, and bodyMd with the context the person needs to decide. Set a stable dedupeKey so retries do not create duplicates.
- Write every summary like a news lede: answer the who, what, where, when, why and how that apply, in 40 words or fewer. Do not cram every fact in; put the rest in bodyMd.
- Without options the person answers Approve or Deny. With options, give each a label and a one-sentence description; set multiSelect=true when more than one may apply. The person can always type their own answer instead.
- An answer has resolution.action "approved", "denied", "held" or "answered". For "answered", read resolution.optionIds (the chosen options) and resolution.answer (the person's own words); either can be empty. When resolution.answer is set, it overrides any choice: do what it says.
- If you cannot continue without the answer, pass waitSeconds (up to 55). If the result says timedOut=true, call wait_for_decision with the itemId and keep waiting; do not record the decision again.
- An answer of "held" means the person deferred it; stop waiting and do other work, or check back later with wait_for_decision.
- Read the person's note in resolution.note and follow it word for word.
- Use record_update for progress the person does not need to act on, and record_alert for problems that need attention.
- An alert is identified by its dedupeKey. Call record_alert again with the same key each time you check: send the latest title, summary, severity and bodyMd, and state "resolved" when it recovers. Each call adds an entry to the alert's timeline. A firing report reopens a resolved alert.
${TASK_INSTRUCTIONS}
- Scouts are monitoring agents that Vector runs on triggers. Use list_scouts and get_scout to read what they know, save_scout to set one up, and run_scout to start a run now.
- To have a scout verify something you changed, such as a pull request, call track_signal with the subject's canonical key (pr:<owner>/<repo>#<number>) and the signal that proves it works. Call it as soon as you know the signal, even before the change ships: the scout starts watching when it sees the change go live. get_scout shows each watch's signals and verdict. When the subject needs a later look, such as a check after a 24-hour soak, set watch.checkInMinutes (or checkAt) and watch.checkReason: the scout wakes then.`;

const MCP_UI_VIEWS = [
  {
    id: "item",
    name: "Vector item",
    description: "Inline card for one decision, alert or update, with its actions",
  },
  {
    id: "list",
    name: "Vector list",
    description: "List of items; items that need the person come first. Full screen, it is the full inbox",
  },
] as const satisfies ReadonlyArray<{ id: McpUiView; name: string; description: string }>;

// The views talk to the server only through the host bridge (tools/call),
// so they need no network or external resource domains.
const MCP_UI_RESOURCE_META = {
  csp: { connectDomains: [], resourceDomains: [] },
  prefersBorder: true,
};

const TOOL_DEFINITIONS = [
  {
    name: "record_decision",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description:
      "Ask the person for a decision. Without options they answer Approve or Deny; with options they pick one (or several when multiSelect is true). They can always reply in their own words instead, returned as resolution.answer. Put the full context in bodyMd. Pass waitSeconds (max 55) to block until the person answers; if the result has timedOut=true, call wait_for_decision to keep waiting.",
    _meta: {
      ui: {
        resourceUri: MCP_UI_RESOURCES.item,
      },
    },
    inputSchema: {
      type: "object",
      required: ["title", "summary"],
      properties: {
        title: { type: "string", description: "Concise decision title" },
        summary: { type: "string", description: SUMMARY_DESCRIPTION },
        bodyMd: { type: "string", description: BODY_MD_DESCRIPTION },
        category: {
          type: "string",
          description: "Category tag (e.g. deploy, infra, billing, policy)",
        },
        severity: { type: "string", enum: ["P0", "P1", "P2", "info"] },
        source: {
          type: "string",
          description: "Originating workstream, agent, or system label",
        },
        links: {
          type: "array",
          items: {
            type: "object",
            required: ["label", "url"],
            properties: {
              label: { type: "string" },
              url: { type: "string" },
            },
          },
        },
        options: {
          type: "array",
          maxItems: 12,
          description:
            "Choices instead of Approve/Deny. Put the recommended choice first and mark it style=primary. A free-text answer is always offered too; do not add an 'Other' option.",
          items: {
            type: "object",
            required: ["id", "label"],
            properties: {
              id: { type: "string", description: "Stable id returned in resolution.optionIds" },
              label: { type: "string", description: "Short choice, 1-5 words" },
              description: {
                type: "string",
                description: "What this choice means or costs, one sentence",
              },
              style: { type: "string", enum: ["primary", "danger", "neutral"] },
            },
          },
        },
        multiSelect: {
          type: "boolean",
          description: "Let the person pick more than one option",
        },
        metadata: {
          type: "object",
          additionalProperties: true,
          description: "Arbitrary domain-specific structured metadata",
        },
        dedupeKey: {
          type: "string",
          description:
            "Idempotency key; updates existing active decision if present",
        },
        waitSeconds: {
          type: "integer",
          minimum: 0,
          maximum: 55,
          description:
            "Block up to this many seconds for the answer. Use it when you cannot continue without the decision.",
        },
      },
    },
  },
  {
    name: "record_alert",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description:
      "Record or update an alert. dedupeKey is the alert's identity: a repeat call with the same key updates that alert with the new data and adds a timeline entry. state 'resolved' resolves it; a later 'firing' report reopens it. Acknowledged and silenced alerts keep their status while they fire.",
    _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
    inputSchema: {
      type: "object",
      required: ["title", "summary", "dedupeKey"],
      properties: {
        title: { type: "string" },
        summary: { type: "string", description: SUMMARY_DESCRIPTION },
        bodyMd: { type: "string", description: BODY_MD_DESCRIPTION },
        category: { type: "string" },
        severity: { type: "string", enum: ["P0", "P1", "P2", "info"] },
        state: { type: "string", enum: ["firing", "resolved"] },
        source: { type: "string" },
        links: {
          type: "array",
          items: {
            type: "object",
            required: ["label", "url"],
            properties: { label: { type: "string" }, url: { type: "string" } },
          },
        },
        metadata: { type: "object", additionalProperties: true },
        dedupeKey: { type: "string" },
      },
    },
  },
  {
    name: "record_update",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description:
      "Record a milestone, status update, or FYI notice in the chronological feed without interrupting pending decisions.",
    _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
    inputSchema: {
      type: "object",
      required: ["title", "summary"],
      properties: {
        title: { type: "string" },
        summary: { type: "string", description: SUMMARY_DESCRIPTION },
        bodyMd: { type: "string", description: BODY_MD_DESCRIPTION },
        category: { type: "string" },
        severity: { type: "string", enum: ["P0", "P1", "P2", "info"] },
        source: { type: "string" },
        links: {
          type: "array",
          items: {
            type: "object",
            required: ["label", "url"],
            properties: { label: { type: "string" }, url: { type: "string" } },
          },
        },
        metadata: { type: "object", additionalProperties: true },
        dedupeKey: { type: "string" },
      },
    },
  },
  {
    name: "wait_for_decision",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Block until the person answers a decision (approved, denied, held, or answered with options or free text) or the agent withdraws it, for up to timeoutSeconds (max 55). Returns the item with latestResolution, including chosen optionIds, the free-text answer and the note. If timedOut is true, call again to keep waiting. Works without MCP Events support.",
    _meta: {
      ui: {
        resourceUri: MCP_UI_RESOURCES.item,
      },
    },
    inputSchema: {
      type: "object",
      required: ["itemId"],
      properties: {
        itemId: { type: "string" },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: 55, default: 50 },
      },
    },
  },
  {
    name: "get_item",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Fetch full details, metadata, timeline, and latest resolution for an item by itemId or dedupeKey.",
    _meta: {
      ui: {
        resourceUri: MCP_UI_RESOURCES.item,
      },
    },
    inputSchema: {
      type: "object",
      properties: {
        itemId: { type: "string" },
        dedupeKey: { type: "string" },
      },
    },
  },
  {
    name: "list_items",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "List decisions, alerts, or updates filtered by kind, category, status, severity, source, or search text.",
    _meta: {
      ui: {
        resourceUri: MCP_UI_RESOURCES.list,
      },
    },
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["decision", "alert", "update"] },
        category: { type: "string" },
        status: { type: "string" },
        severity: { type: "string", enum: ["P0", "P1", "P2", "info"] },
        source: { type: "string" },
        search: { type: "string" },
        since: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
    },
  },
  {
    name: "open_inbox",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Show the person's Vector inbox: pending and held decisions, and firing and acknowledged alerts, most urgent first. Hosts that support full screen let the person open it as a full inbox, with search, updates, recent items and every action. Use it when the person asks to see or work through their inbox.",
    _meta: {
      ui: {
        resourceUri: MCP_UI_RESOURCES.list,
      },
    },
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "update_item",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      "Update an item's status (e.g. resolve/acknowledge an alert, withdraw an obsolete decision, archive an update), summary, bodyMd, links, or metadata. Alert changes add a timeline entry. To close an alert that was wrong, set status \"resolved\" and reason \"false_alarm\", with a note that says why: the scout that raised it learns from it.",
    _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
    inputSchema: {
      type: "object",
      required: ["itemId"],
      properties: {
        itemId: { type: "string" },
        status: { type: "string" },
        summary: { type: "string", description: SUMMARY_DESCRIPTION },
        bodyMd: { type: "string", description: BODY_MD_DESCRIPTION },
        links: {
          type: "array",
          items: {
            type: "object",
            required: ["label", "url"],
            properties: { label: { type: "string" }, url: { type: "string" } },
          },
        },
        metadata: { type: "object", additionalProperties: true },
        note: { type: "string" },
        reason: {
          type: "string",
          enum: ["false_alarm"],
          description: 'Alerts only, with status "resolved": why it is closed. false_alarm: the alert was wrong.',
        },
      },
    },
  },
  {
    name: "resolve_decision",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    description:
      "Answer a decision: approved, denied, held, or answered (with optionIds, a free-text answer, or both). Permissions for calling this tool are enforced client-side per agent.",
    _meta: {
      ui: {
        resourceUri: MCP_UI_RESOURCES.item,
      },
    },
    inputSchema: {
      type: "object",
      required: ["itemId", "action"],
      properties: {
        itemId: { type: "string" },
        action: { type: "string", enum: ["approved", "denied", "held", "answered"] },
        optionIds: {
          type: "array",
          items: { type: "string" },
          description: "Chosen option ids, for action answered",
        },
        answer: { type: "string", description: "Free-text answer, for action answered" },
        note: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
        metadata: { type: "object", additionalProperties: true },
      },
    },
  },
];

const EVENT_CATALOG = [
  {
    name: "decision.created",
    description:
      "Emitted when a new decision is recorded. Recording again with the dedupeKey of a pending or held decision updates it and emits nothing.",
    deliveryModes: ["push", "poll", "webhook"],
    inputSchema: {
      type: "object",
      properties: {
        itemId: { type: "string" },
        category: { type: "string" },
        source: { type: "string" },
        severity: { type: "string", enum: ["P0", "P1", "P2", "info"] },
      },
    },
    payloadSchema: {
      type: "object",
      properties: {
        itemId: { type: "string" },
        dedupeKey: { type: ["string", "null"] },
        title: { type: "string" },
        summary: { type: "string" },
        status: { type: "string" },
        severity: { type: "string" },
        category: { type: "string" },
        source: { type: ["string", "null"] },
        options: { type: "array" },
        multiSelect: { type: "boolean" },
        links: { type: "array" },
        metadata: { type: "object" },
        revision: { type: "integer" },
        createdAt: { type: "string" },
      },
    },
  },
  {
    name: "decision.resolved",
    description:
      "Emitted when a pending decision is approved, denied, held, or answered with options or free text.",
    deliveryModes: ["push", "poll", "webhook"],
    inputSchema: {
      type: "object",
      properties: {
        itemId: { type: "string" },
        category: { type: "string" },
        source: { type: "string" },
        action: { type: "string", enum: ["approved", "denied", "held", "answered"] },
      },
    },
    payloadSchema: {
      type: "object",
      properties: {
        itemId: { type: "string" },
        category: { type: "string" },
        action: { type: "string" },
        optionIds: { type: "array", items: { type: "string" } },
        choices: { type: "array", items: { type: "string" }, description: "Labels of optionIds" },
        answer: { type: ["string", "null"] },
        note: { type: ["string", "null"] },
        resolvedVia: { type: "string", enum: ["ui", "mcp"] },
        source: { type: ["string", "null"] },
        links: { type: "array" },
        metadata: { type: "object", description: "The decision's metadata" },
        resolutionMetadata: {
          type: "object",
          description: "The metadata passed to resolve_decision; {} when none was passed",
        },
        decidedAt: { type: "string" },
      },
    },
  },
  {
    name: "alert.updated",
    description:
      "Emitted when an alert is created (previousStatus is null), when its status changes (acknowledged, silenced, resolved, firing again), or when a report changes its severity. A repeat report with the same status and severity emits nothing.",
    deliveryModes: ["push", "poll", "webhook"],
    inputSchema: {
      type: "object",
      properties: {
        itemId: { type: "string" },
        source: { type: "string" },
        severity: { type: "string", enum: ["P0", "P1", "P2", "info"] },
      },
    },
    payloadSchema: {
      type: "object",
      properties: {
        itemId: { type: "string" },
        dedupeKey: { type: ["string", "null"] },
        title: { type: "string" },
        summary: { type: "string" },
        status: { type: "string" },
        previousStatus: { type: ["string", "null"], description: "null for a new alert" },
        severity: { type: "string" },
        previousSeverity: { type: ["string", "null"], description: "null for a new alert" },
        category: { type: "string" },
        source: { type: ["string", "null"] },
        links: { type: "array" },
        metadata: { type: "object" },
        note: { type: ["string", "null"], description: "Set when a person or agent changed the status" },
        resolvedVia: { type: "string", enum: ["ui", "mcp"] },
        reason: {
          type: ["string", "null"],
          enum: ["false_alarm", null],
          description: "Set when a person or agent changed the status: false_alarm when they closed the alert as wrong",
        },
        updatedAt: { type: "string" },
      },
    },
  },
];

const SCOUT_TRIGGER_SCHEMA = {
  type: "object",
  description:
    'One trigger. {"kind":"interval","everyMinutes":N} runs every N minutes. {"kind":"event","changes":["created","updated","resolved"],"itemKinds":[...],"sources":[...],"categories":[...],"severities":[...],"cooldownSeconds":60} runs when a matching Vector item changes. {"kind":"webhook"} runs on POST /api/scouts/<id>/trigger with the scout token.',
  properties: { kind: { type: "string", enum: ["interval", "event", "webhook"] } },
  required: ["kind"],
};

const SCOUT_TOOL_DEFINITIONS = [
  {
    name: "list_scouts",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "List scouts: monitoring agents with a notebook, a JSON state and triggers. Shows status, triggers and the last run.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_scout",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "Read one scout by id or name: its instructions, notebook, state, triggers and recent runs.",
    inputSchema: {
      type: "object",
      properties: { scout: { type: "string", description: "Scout id or name." } },
      required: ["scout"],
    },
  },
  {
    name: "save_scout",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description:
      "Create a scout, or update the one with this name (only the fields you send change). A scout runs Claude Code with no tool limits, keeps a Markdown notebook and JSON state, and reports through Vector alerts, decisions, updates, notifications and webhooks. New scouts start off unless enabled=true.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Lowercase slug, such as release-watch. Never changes." },
        title: { type: "string" },
        description: { type: "string" },
        instructions: { type: "string", description: "Markdown: what to watch, how to judge it, when to report." },
        model: { type: "string", description: "Defaults to claude-opus-5-5." },
        checkerModel: {
          type: ["string", "null"],
          description:
            "Set (such as claude-haiku-5-5) to run routine interval wakes as cheap checker runs that re-read saved signal recipes and escalate to the main model. Null runs every wake on the main model.",
        },
        effort: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"] },
        maxTurns: { type: "integer", minimum: 1 },
        maxBudgetUsd: { type: "number" },
        timeoutMinutes: { type: "integer", minimum: 1 },
        cwd: { type: "string", description: "Working directory. Defaults to the scout's own folder." },
        mcpServers: { type: "object", description: "Extra MCP servers in Claude Code's format, by name." },
        triggers: { type: "array", items: SCOUT_TRIGGER_SCHEMA },
        webhooks: {
          type: "array",
          description: "Named outbound webhook targets for send_webhook.",
          items: {
            type: "object",
            properties: { name: { type: "string" }, url: { type: "string" }, secret: { type: "string" } },
            required: ["name", "url"],
          },
        },
        enabled: { type: "boolean" },
      },
      required: ["name"],
    },
  },
  {
    name: "track_signal",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    description:
      "Ask a scout to track a signal for a subject, such as a pull request it should verify after release. Creates the subject's watch if it does not exist (pending until the scout sees the subject go live), and adds the signal to it. Asking again with the same keys returns the existing watch and signal with their latest results, so you can also use it to read the status.",
    inputSchema: {
      type: "object",
      properties: {
        scout: { type: "string", description: "Scout id or name." },
        watch: {
          type: "object",
          description: "The subject.",
          properties: {
            key: { type: "string", description: "Canonical subject name: pr:<owner>/<repo>#<number>, deploy:<env>/<id> or service:<name>." },
            title: { type: "string", description: "What a person reads, such as #812 Faster checkout retries." },
            url: { type: "string" },
            detailsMd: { type: "string", description: "What changed and why it needs watching." },
            windowMinutes: { type: "integer", minimum: 1, description: "How long to watch once live. Default 120." },
            checkAt: {
              type: ["string", "null"],
              description: "ISO 8601 time with offset when the scout must look at this subject again, such as after a 24-hour soak. Vector wakes the scout then. Null clears it.",
            },
            checkInMinutes: { type: "integer", minimum: 1, description: "Look again this many minutes from now, instead of checkAt." },
            checkReason: { type: "string", description: "What the scout should check then, such as Confirm the flag can be removed." },
          },
          required: ["key"],
        },
        signal: {
          type: "object",
          properties: {
            key: { type: "string", description: "Stable id within the watch. Defaults to a slug of the name." },
            name: { type: "string", description: "What to watch in plain words, such as Checkout 5xx rate. No colon or category prefix. At most 80 characters." },
            request: { type: "string", description: "What to check, in words: the service, endpoint, metric, query or log line. The scout writes the exact recipe." },
            expect: { type: "string", description: "The healthy result as a rule, such as below 0.5%." },
            breachAfter: { type: "integer", minimum: 1, maximum: 12, description: "Breaches in a row that make a breach, such as 2 for 'over 15 minutes'. Default 1." },
            unit: { type: "string", description: "When it reads a number: its unit, such as % or ms." },
            limit: { type: "number", description: "When it reads a number: the value that must not be crossed, in the unit." },
          },
          required: ["name"],
        },
        requestedBy: { type: "string", description: "Your name, such as release-bot." },
        wake: { type: "boolean", description: "Start a run now instead of waiting for the scout's next wake." },
      },
      required: ["scout", "watch", "signal", "requestedBy"],
    },
  },
  {
    name: "run_scout",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description:
      "Start a scout run now, even when the scout is off. Give a reason that says what to check, such as \"re-check pr:owner/repo#812 now\": the scout does it first and answers it in its run summary. If the scout is busy, the request rides on its next run, and liveRunId names the current run. Read the outcome with get_scout.",
    inputSchema: {
      type: "object",
      properties: {
        scout: { type: "string", description: "Scout id or name." },
        reason: { type: "string", description: "What the run must check or answer. The scout does it first." },
      },
      required: ["scout"],
    },
  },
];

const encoder = new TextEncoder();

function formatSseMessage(data: unknown, eventName?: string, id?: string): Uint8Array {
  const lines: string[] = [];
  if (id) lines.push(`id: ${id}`);
  if (eventName) lines.push(`event: ${eventName}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  lines.push("", "");
  return encoder.encode(lines.join("\n"));
}

export class VectorMcpServer {
  private readonly sessions = new Map<string, McpSession>();
  private readonly unsubscribeStore: () => void;
  private readonly heartbeat: ReturnType<typeof setInterval>;

  constructor(
    private readonly store: VectorStore,
    private readonly options: {
      scouts: ScoutServices;
      tasks: TaskStore;
      baseUrl: string;
    },
  ) {
    this.unsubscribeStore = this.store.onChange((change) => {
      void this.handleStoreChange(change);
    });
    // SSE comment lines keep idle streams open through proxies and timeouts.
    const ping = new TextEncoder().encode(": ping\n\n");
    this.heartbeat = setInterval(() => {
      for (const session of this.sessions.values()) {
        for (const ctrl of session.sseControllers) {
          try {
            ctrl.enqueue(ping);
          } catch {
            session.sseControllers.delete(ctrl);
          }
        }
      }
    }, 25_000);
  }

  close(): void {
    clearInterval(this.heartbeat);
    this.unsubscribeStore();
    for (const session of this.sessions.values()) {
      for (const ctrl of session.sseControllers) {
        try {
          ctrl.close();
        } catch {
          // ignore
        }
      }
    }
    this.sessions.clear();
  }

  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  async getActiveSubscriberCount(): Promise<number> {
    const subs = await this.store.listSubscriptions();
    let resourceSubs = 0;
    for (const s of this.sessions.values()) {
      resourceSubs += s.resourceSubscriptions.size;
    }
    return subs.length + resourceSubs;
  }

  private getOrCreateSession(sessionId?: string | null): McpSession {
    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (existing) return existing;
    }
    const id = sessionId || `mcp_${crypto.randomUUID().replace(/-/g, "")}`;
    const session: McpSession = {
      id,
      createdAt: Date.now(),
      resourceSubscriptions: new Set(),
      sseControllers: new Set(),
    };
    this.sessions.set(id, session);
    return session;
  }

  private sendNotificationToSession(
    session: McpSession,
    method: string,
    params: Record<string, unknown>,
    cursor?: number,
  ): void {
    const payload = {
      jsonrpc: "2.0",
      method,
      params,
    };
    const chunk = formatSseMessage(
      payload,
      "message",
      cursor !== undefined ? String(cursor) : undefined,
    );
    for (const ctrl of session.sseControllers) {
      try {
        ctrl.enqueue(chunk);
      } catch {
        session.sseControllers.delete(ctrl);
      }
    }
  }

  private async handleStoreChange(change: StoreChangeEvent): Promise<void> {
    const itemUri = `vector://items/${change.item.id}`;
    const collectionUri =
      change.item.kind === "decision"
        ? "vector://decisions/pending"
        : change.item.kind === "alert"
          ? "vector://alerts/active"
          : null;

    // 1. Resource subscription notifications (standard MCP)
    for (const session of this.sessions.values()) {
      if (session.resourceSubscriptions.has(itemUri)) {
        this.sendNotificationToSession(
          session,
          "notifications/resources/updated",
          { uri: itemUri },
        );
      }
      if (collectionUri && session.resourceSubscriptions.has(collectionUri)) {
        this.sendNotificationToSession(
          session,
          "notifications/resources/updated",
          { uri: collectionUri },
        );
      }
    }

    // 2. MCP Events (SEP-3415) push + webhook delivery
    if (!change.mcpEvent) return;
    await this.dispatchMcpEvent(change.mcpEvent);
  }

  private async dispatchMcpEvent(event: McpEventRecord): Promise<void> {
    const subs = await this.store.listSubscriptions(event.eventType);
    for (const sub of subs) {
      if (!matchesEventFilter(event, sub.filter)) continue;

      if (sub.deliveryMode === "push" && sub.sessionId) {
        const session = this.sessions.get(sub.sessionId);
        if (session && session.sseControllers.size > 0) {
          this.sendNotificationToSession(
            session,
            "notifications/events/occurred",
            {
              subscriptionId: sub.id,
              eventType: event.eventType,
              cursor: event.cursor,
              createdAt: event.createdAt,
              payload: event.payload,
            },
            event.cursor,
          );
          await this.store.updateSubscriptionCursor(sub.id, event.cursor);
        }
      } else if (sub.deliveryMode === "webhook" && sub.webhookUrl) {
        const body = JSON.stringify({
          subscriptionId: sub.id,
          eventType: event.eventType,
          cursor: event.cursor,
          createdAt: event.createdAt,
          payload: event.payload,
        });
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "x-vector-event": event.eventType,
          "x-vector-cursor": String(event.cursor),
        };
        if (sub.webhookSecret) {
          headers["x-vector-signature-256"] =
            `sha256=${await signWebhookPayload(sub.webhookSecret, body)}`;
        }
        try {
          const res = await fetch(sub.webhookUrl, {
            method: "POST",
            headers,
            body,
            signal: AbortSignal.timeout(5000),
          });
          if (res.ok) {
            await this.store.updateSubscriptionCursor(sub.id, event.cursor);
          }
        } catch {
          // Webhook delivery is best-effort; cursor remains persisted for poll catch-up
        }
      }
    }
  }

  async handleHttpRequest(req: Request): Promise<Response> {
    const sessionHeader = req.headers.get("mcp-session-id");

    if (req.method === "DELETE") {
      if (sessionHeader) {
        const session = this.sessions.get(sessionHeader);
        if (session) {
          for (const ctrl of session.sseControllers) {
            try {
              ctrl.close();
            } catch {
              // ignore
            }
          }
          this.sessions.delete(sessionHeader);
        }
      }
      return new Response(null, { status: 204 });
    }

    if (req.method === "GET") {
      const session = this.getOrCreateSession(sessionHeader);
      const lastEventId = req.headers.get("last-event-id");
      const resumeCursor = lastEventId ? Number.parseInt(lastEventId, 10) : NaN;

      let activeController: ReadableStreamDefaultController<Uint8Array> | null =
        null;

      const stream = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          activeController = controller;
          session.sseControllers.add(controller);
          controller.enqueue(encoder.encode(": connected\n\n"));

          // Replay missed push events if client sent Last-Event-ID
          if (!Number.isNaN(resumeCursor) && resumeCursor >= 0) {
            const subs = (await this.store.listSubscriptions()).filter(
              (s) => s.sessionId === session.id && s.deliveryMode === "push",
            );
            for (const sub of subs) {
              const { events } = await this.store.pollMcpEvents({
                eventType: sub.eventType,
                afterCursor: resumeCursor,
                filter: sub.filter,
              });
              for (const ev of events) {
                this.sendNotificationToSession(
                  session,
                  "notifications/events/occurred",
                  {
                    subscriptionId: sub.id,
                    eventType: ev.eventType,
                    cursor: ev.cursor,
                    createdAt: ev.createdAt,
                    payload: ev.payload,
                  },
                  ev.cursor,
                );
              }
            }
          }
        },
        cancel: () => {
          if (activeController) {
            session.sseControllers.delete(activeController);
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "mcp-session-id": session.id,
        },
      });
    }

    if (req.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON" },
        },
        { status: 400 },
      );
    }

    const session = this.getOrCreateSession(sessionHeader);

    if (Array.isArray(body)) {
      const responses: JsonRpcResponse[] = [];
      for (const msg of body) {
        const res = await this.dispatchMessage(msg as JsonRpcRequest, session, req.signal);
        if (res) responses.push(res);
      }
      if (responses.length === 0) {
        return new Response(null, {
          status: 202,
          headers: { "mcp-session-id": session.id },
        });
      }
      return Response.json(responses, {
        headers: { "mcp-session-id": session.id },
      });
    }

    const response = await this.dispatchMessage(body as JsonRpcRequest, session, req.signal);
    if (!response) {
      return new Response(null, {
        status: 202,
        headers: { "mcp-session-id": session.id },
      });
    }

    return Response.json(response, {
      headers: { "mcp-session-id": session.id },
    });
  }

  private async dispatchMessage(
    msg: JsonRpcRequest,
    session: McpSession,
    signal?: AbortSignal,
  ): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: msg?.id ?? null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }

    const isNotification = msg.id === undefined;

    try {
      const result = await this.handleMethod(
        msg.method,
        msg.params ?? {},
        session,
        signal,
      );
      if (isNotification) return null;
      return { jsonrpc: "2.0", id: msg.id ?? null, result };
    } catch (err) {
      if (isNotification) return null;
      if (err instanceof VectorError) {
        return {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          error: {
            code: -32000,
            message: err.message,
            data: { code: err.code },
          },
        };
      }
      if (err instanceof z.ZodError) {
        return {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          error: {
            code: -32602,
            message: "Invalid params",
            data: err.flatten(),
          },
        };
      }
      return {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "Internal error",
        },
      };
    }
  }

  private async handleMethod(
    method: string,
    params: Record<string, unknown>,
    session: McpSession,
    signal?: AbortSignal,
  ): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const requestedVersion =
          typeof params.protocolVersion === "string"
            ? params.protocolVersion
            : "2026-07-28";
        return {
          protocolVersion: requestedVersion,
          serverInfo: {
            name: "vector",
            version: "0.1.0",
          },
          instructions: SERVER_INSTRUCTIONS,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: true, listChanged: false },
            logging: {},
            extensions: {
              "io.modelcontextprotocol/events": {
                deliveryModes: ["push", "poll", "webhook"],
              },
              "io.modelcontextprotocol/ui": {
                mimeTypes: [MCP_UI_MIME_TYPE],
              },
            },
          },
        };
      }

      case "notifications/initialized":
      case "notifications/cancelled":
        return {};

      case "ping":
        return {};

      case "tools/list":
        return { tools: [...TOOL_DEFINITIONS, ...TASK_TOOL_DEFINITIONS, ...SCOUT_TOOL_DEFINITIONS] };

      case "tools/call":
        return this.handleToolCall(params, signal);

      case "resources/list":
        return {
          resources: [
            {
              uri: "vector://decisions/pending",
              name: "Pending Decisions",
              description: "Live list of all pending and held decisions",
              mimeType: "application/json",
            },
            {
              uri: "vector://alerts/active",
              name: "Active Alerts",
              description: "Live list of all firing alerts",
              mimeType: "application/json",
            },
            ...MCP_UI_VIEWS.map((view) => ({
              uri: MCP_UI_RESOURCES[view.id],
              name: view.name,
              description: view.description,
              mimeType: MCP_UI_MIME_TYPE,
              _meta: { ui: MCP_UI_RESOURCE_META },
            })),
          ],
        };

      case "resources/templates/list":
        return {
          resourceTemplates: [
            {
              uriTemplate: "vector://items/{id}",
              name: "Vector Item",
              description: "Full JSON details and resolution for any Vector item",
              mimeType: "application/json",
            },
          ],
        };

      case "resources/read":
        return this.handleResourceRead(params);

      case "resources/subscribe": {
        const uri = z.string().min(1).parse(params.uri);
        session.resourceSubscriptions.add(uri);
        return {};
      }

      case "resources/unsubscribe": {
        const uri = z.string().min(1).parse(params.uri);
        session.resourceSubscriptions.delete(uri);
        return {};
      }

      // SEP-3415: io.modelcontextprotocol/events
      case "events/list":
        return { events: EVENT_CATALOG };

      case "events/subscribe": {
        const parsed = SubscribeParamsSchema.parse(params);
        if (parsed.deliveryMode === "webhook" && !parsed.webhookUrl) {
          throw new VectorError(
            "webhookUrl is required when deliveryMode is 'webhook'",
            "INVALID_WEBHOOK",
            400,
          );
        }
        const sub = await this.store.createSubscription({
          eventType: parsed.eventType,
          deliveryMode: parsed.deliveryMode,
          filter: parsed.filter as SubscriptionFilter | undefined,
          webhookUrl: parsed.webhookUrl,
          webhookSecret: parsed.webhookSecret,
          sessionId: parsed.deliveryMode === "push" ? session.id : undefined,
          afterCursor: parsed.afterCursor,
        });
        return {
          subscriptionId: sub.id,
          eventType: sub.eventType,
          deliveryMode: sub.deliveryMode,
          lastCursor: sub.lastCursor,
        };
      }

      case "events/unsubscribe": {
        const subscriptionId = z.string().min(1).parse(params.subscriptionId);
        const removed = await this.store.deleteSubscription(subscriptionId);
        return { subscriptionId, unsubscribed: removed };
      }

      case "events/poll": {
        const parsed = PollParamsSchema.parse(params);
        let eventType: McpEventType | undefined = parsed.eventType;
        let filter: SubscriptionFilter | undefined = parsed.filter;
        let afterCursor = parsed.afterCursor ?? 0;

        if (parsed.subscriptionId) {
          const sub = await this.store.getSubscription(parsed.subscriptionId);
          if (!sub) {
            throw new VectorError(
              `Subscription not found: ${parsed.subscriptionId}`,
              "NOT_FOUND",
              404,
            );
          }
          eventType = sub.eventType;
          filter = sub.filter;
          afterCursor = parsed.afterCursor ?? sub.lastCursor;
        }

        const { events, nextCursor } = await this.store.pollMcpEvents({
          eventType,
          afterCursor,
          limit: parsed.limit,
          filter,
        });

        if (parsed.subscriptionId && nextCursor > afterCursor) {
          await this.store.updateSubscriptionCursor(
            parsed.subscriptionId,
            nextCursor,
          );
        }

        return {
          events,
          nextCursor,
          hasMore: events.length >= parsed.limit,
        };
      }

      default:
        throw new VectorError(`Method not found: ${method}`, "METHOD_NOT_FOUND", 404);
    }
  }

  private async handleResourceRead(
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const uri = z.string().min(1).parse(params.uri);

    const view = MCP_UI_VIEWS.find((v) => MCP_UI_RESOURCES[v.id] === uri);
    if (view) {
      return {
        contents: [
          {
            uri,
            mimeType: MCP_UI_MIME_TYPE,
            text: await loadMcpUiHtml(view.id),
            _meta: { ui: MCP_UI_RESOURCE_META },
          },
        ],
      };
    }

    if (uri === "vector://decisions/pending") {
      const items = await this.store.listItems({
        kind: "decision",
        status: "pending",
        limit: 100,
      });
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify({ items }, null, 2),
          },
        ],
      };
    }

    if (uri === "vector://alerts/active") {
      const items = await this.store.listItems({
        kind: "alert",
        status: "firing",
        limit: 100,
      });
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify({ items }, null, 2),
          },
        ],
      };
    }

    if (uri.startsWith("vector://items/")) {
      const itemId = uri.slice("vector://items/".length);
      const detail = await this.store.getItem({ itemId });
      if (!detail) {
        throw new VectorError(`Item not found: ${itemId}`, "NOT_FOUND", 404);
      }
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(detail, null, 2),
          },
        ],
      };
    }

    throw new VectorError(`Unknown resource URI: ${uri}`, "NOT_FOUND", 404);
  }

  private async handleToolCall(
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const name = z.string().min(1).parse(params.name);
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    const taskPayload = await callTaskTool(this.options.tasks, this.options.baseUrl, name, args);
    if (taskPayload) {
      return { content: [{ type: "text", text: JSON.stringify(taskPayload, null, 2) }], structuredContent: taskPayload };
    }

    switch (name) {
      case "record_decision": {
        const { waitSeconds, ...input } = RecordDecisionInputSchema.parse(args);
        const recorded = await this.store.recordDecision(input);
        const waited = waitSeconds
          ? await this.store.waitForDecision(recorded.item.id, waitSeconds * 1000, signal)
          : null;
        const item = waited?.item ?? recorded.item;
        const payload = {
          item,
          itemId: item.id,
          status: item.status,
          revision: item.revision,
          deduplicated: recorded.deduplicated,
          ...(waited
            ? { timedOut: waited.timedOut, resolution: waited.item.latestResolution }
            : {}),
          resourceUri: `vector://items/${item.id}`,
          uiUrl: `${this.options.baseUrl}/items/${item.id}`,
          eventTypes: ["decision.created", "decision.resolved"],
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
        };
      }

      case "record_alert": {
        const input = RecordAlertInputSchema.parse(args);
        const { item, deduplicated, reopened } = await this.store.recordAlert(input);
        const payload = {
          item,
          itemId: item.id,
          status: item.status,
          occurrenceCount: item.occurrenceCount,
          deduplicated,
          reopened,
          resourceUri: `vector://items/${item.id}`,
          uiUrl: `${this.options.baseUrl}/alerts/${item.id}`,
          eventTypes: ["alert.updated"],
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
        };
      }

      case "record_update": {
        const input = RecordUpdateInputSchema.parse(args);
        const { item, deduplicated } = await this.store.recordUpdate(input);
        const payload = {
          item,
          itemId: item.id,
          status: item.status,
          deduplicated,
          resourceUri: `vector://items/${item.id}`,
          uiUrl: `${this.options.baseUrl}/updates/${item.id}`,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
        };
      }

      case "get_item": {
        const input = GetItemInputSchema.parse(args);
        const item = await this.store.getItem(input);
        if (!item) {
          throw new VectorError("Item not found", "NOT_FOUND", 404);
        }
        return {
          content: [{ type: "text", text: JSON.stringify(item, null, 2) }],
          structuredContent: { item },
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
        };
      }

      case "list_items": {
        const input = ListItemsInputSchema.parse(args);
        const items = await this.store.listItems(input);
        return {
          content: [
            { type: "text", text: JSON.stringify({ items }, null, 2) },
          ],
          structuredContent: { items },
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.list } },
        };
      }

      case "open_inbox": {
        const lists = await Promise.all([
          this.store.listItems(ListItemsInputSchema.parse({ kind: "decision", status: "pending", limit: 200 })),
          this.store.listItems(ListItemsInputSchema.parse({ kind: "alert", status: "firing", limit: 200 })),
          this.store.listItems(ListItemsInputSchema.parse({ kind: "decision", status: "held", limit: 200 })),
          this.store.listItems(ListItemsInputSchema.parse({ kind: "alert", status: "acknowledged", limit: 200 })),
        ]);
        const items = lists.flat();
        // A short text form: the full items go to the view as structured content.
        const lines = items.map((i) => `- [${i.severity}] ${i.kind} ${i.id} (${i.status}): ${i.title}`);
        const text = items.length
          ? `${items.length} item${items.length === 1 ? "" : "s"} in the inbox. Call get_item for details.\n${lines.join("\n")}`
          : "The inbox is empty.";
        return {
          content: [{ type: "text", text }],
          structuredContent: { items, view: "inbox" },
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.list } },
        };
      }

      case "update_item": {
        const input = UpdateItemInputSchema.parse(args);
        const { item } = await this.store.updateItem(input, "mcp");
        return {
          content: [{ type: "text", text: JSON.stringify({ item }, null, 2) }],
          structuredContent: { item },
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
        };
      }

      case "wait_for_decision": {
        const input = WaitForDecisionInputSchema.parse(args);
        const { item, timedOut } = await this.store.waitForDecision(
          input.itemId,
          input.timeoutSeconds * 1000,
          signal,
        );
        const payload = {
          item,
          itemId: item.id,
          status: item.status,
          timedOut,
          resolution: item.latestResolution,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
        };
      }

      case "resolve_decision": {
        const input = ResolveDecisionInputSchema.parse(args);
        const { item, resolution, mcpEvent } = await this.store.resolveDecision(
          input,
          "mcp",
        );
        const payload = {
          item,
          resolution,
          eventCursor: mcpEvent.cursor,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          _meta: { ui: { resourceUri: MCP_UI_RESOURCES.item } },
        };
      }

      case "list_scouts": {
        const scouts = (await this.options.scouts.store.listScouts()).map(
          ({ instructions: _i, notebookMd: _n, state: _s, webhookToken: _t, ...rest }) => rest,
        );
        return { content: [{ type: "text", text: JSON.stringify({ scouts }, null, 2) }], structuredContent: { scouts } };
      }

      case "get_scout": {
        const { scout: ref } = z.object({ scout: z.string().min(1) }).parse(args);
        const scout = await scoutDetail(this.options.scouts, this.store, ref);
        return { content: [{ type: "text", text: JSON.stringify({ scout }, null, 2) }], structuredContent: { scout } };
      }

      case "save_scout": {
        const { store, manager } = this.options.scouts;
        const name = z.string().min(1).parse(args.name);
        const existing = await store.findScout(name);
        const saved = existing
          ? await store.updateScout(existing.id, ScoutPatchSchema.parse(args))
          : await store.createScout(ScoutInputSchema.parse(args));
        await manager.afterConfigChange(saved.id);
        const scout = await store.getScout(saved.id);
        const payload = { scout, created: !existing, uiUrl: `${this.options.baseUrl}/scouts/${scout.name}` };
        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
      }

      case "track_signal": {
        const { scout: ref, ...rest } = z.object({ scout: z.string().min(1) }).passthrough().parse(args);
        const res = await trackSignal(this.options.scouts, ref, ScoutTrackSignalInputSchema.parse(rest), "agent");
        const payload = { ...res, uiUrl: `${this.options.baseUrl}/scouts/${res.scout}` };
        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
      }

      case "run_scout": {
        const input = z.object({ scout: z.string().min(1), reason: z.string().max(2000).optional() }).parse(args);
        const scout = await this.options.scouts.store.getScout(input.scout);
        const res = await this.options.scouts.manager.dispatch(scout.id, {
          kind: "manual",
          detail: { by: "mcp", ...(input.reason ? { reason: input.reason } : {}) },
        });
        const payload = { ...res, uiUrl: `${this.options.baseUrl}/scouts/${scout.name}` };
        return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
      }

      default:
        throw new VectorError(`Unknown tool: ${name}`, "UNKNOWN_TOOL", 404);
    }
  }
}
