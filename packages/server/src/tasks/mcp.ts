import {
  DEFAULT_STALE_AFTER_HOURS,
  ListTasksInputSchema,
  PAUSED_STALE_DAYS,
  StartTaskInputSchema,
  type Task,
  UpdateTaskInputSchema,
} from "@vector/shared";
import { z } from "zod";
import type { TaskStore } from "./store.ts";

export const TASK_INSTRUCTIONS = `- Track work that has more than one phase, or that outlives one session, as a task. Call start_task with every phase you plan, even the ones that may not happen, and a stable key. Call list_tasks first when you take over work that may already have a task.
- Call update_task when a phase starts or finishes, with the result (what was done) and links to the pull requests, plans, Slack messages, threads or Vector items that show it. A task is completed only when every phase is done. If the work ends earlier, set status "stopped" with a note that says why and what remains; if it waits, set "paused" with a note and resumeAt.
- A task with no update for ${DEFAULT_STALE_AFTER_HOURS} hours (or its staleAfterHours) shows as stale. Send an update_task note while long work goes on. Before you move to other work, finish, pause or stop your open tasks.`;

const LINKS = {
  type: "array",
  description: "Pull requests, plans, Slack messages, threads (t3-thread://) and Vector items (vector://items/<id>).",
  items: {
    type: "object",
    required: ["label", "url"],
    properties: {
      label: { type: "string", description: "What it is, such as PR #812: Faster checkout" },
      url: { type: "string" },
    },
  },
};

const NEW_PHASE = {
  type: "object",
  required: ["title"],
  properties: {
    key: { type: "string", description: "Stable id within the task. Defaults to a slug of the title." },
    title: { type: "string", description: "Short name, such as Move the read path" },
    description: { type: "string", description: "What this phase must deliver" },
  },
};

const BY = { type: "string", description: "Your name, such as checkout-coordinator" };

export const TASK_TOOL_DEFINITIONS = [
  {
    name: "start_task",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      "Start tracking a task with its planned phases. The first phase becomes active. List every phase you plan, so a person can see how much is left. If the key exists, the task comes back unchanged with created=false: continue it with update_task. To record work already under way, start it, then report the finished phases with update_task.",
    inputSchema: {
      type: "object",
      required: ["key", "title", "goal", "owner", "phases"],
      properties: {
        key: { type: "string", description: "Stable identity, such as task:<repo or stream>/<topic>" },
        title: { type: "string" },
        goal: { type: "string", description: "What is true when the whole task is complete, in 40 words or fewer" },
        bodyMd: { type: "string", description: "Markdown scope and context: what is in, what is out" },
        owner: { type: "string", description: "The workstream or agent that owns it" },
        threadUrl: { type: "string", description: "Link to the owning thread (t3-thread:// or https://)" },
        phases: { type: "array", minItems: 1, items: NEW_PHASE },
        links: LINKS,
        staleAfterHours: {
          type: "integer",
          minimum: 1,
          description: `Hours without an update before the task shows as stale. Default ${DEFAULT_STALE_AFTER_HOURS}.`,
        },
        by: BY,
      },
    },
  },
  {
    name: "update_task",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "Report progress on a task. Send only what changed: phases merge by key, links are added. Finishing the last phase completes the task. Reports with phase changes and status apply together or not at all.",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "Task id or key" },
        note: {
          type: "string",
          description: "Progress in plain words. Required to pause or stop, to remove a phase and to reopen a finished phase: say why.",
        },
        phases: {
          type: "array",
          items: {
            type: "object",
            required: ["key"],
            properties: {
              key: { type: "string" },
              status: { type: "string", enum: ["pending", "active", "done"] },
              result: { type: "string", description: "What was done, with evidence. Required to finish a phase." },
              links: LINKS,
              title: { type: "string" },
              description: { type: "string" },
            },
          },
        },
        status: {
          type: "string",
          enum: ["in_progress", "paused", "stopped", "completed"],
          description:
            "stopped: the work ends here with phases left. paused: it will continue. completed: every phase is done. in_progress: resume.",
        },
        resumeAt: {
          type: ["string", "null"],
          description: `Paused tasks: ISO 8601 time with offset when work should continue. The task shows as stale after it, or after ${PAUSED_STALE_DAYS} days without one.`,
        },
        addPhases: { type: "array", items: NEW_PHASE, description: "New phases, added at the end of the plan" },
        removePhases: { type: "array", items: { type: "string" }, description: "Keys of phases that never started and leave the plan" },
        links: LINKS,
        owner: { type: "string", description: "New owner, when the work changes hands" },
        threadUrl: { type: ["string", "null"] },
        title: { type: "string" },
        goal: { type: "string" },
        bodyMd: { type: "string" },
        staleAfterHours: { type: "integer", minimum: 1 },
        by: BY,
      },
    },
  },
  {
    name: "get_task",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Read one task by id or key: its phases, results, links and full history.",
    inputSchema: { type: "object", required: ["task"], properties: { task: { type: "string", description: "Task id or key" } } },
  },
  {
    name: "list_tasks",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "List tasks, open ones first, one short row each: status, phases done, current phase, owner, thread, last update and why it is stale. Read phases, results and links with get_task. total counts every match. Set stale=true to find open work that nobody has updated: it is quiet, past its resume time, or paused too long.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["in_progress", "paused", "stopped", "completed"] },
        open: { type: "boolean", description: "true: in progress or paused. false: stopped or completed." },
        stale: { type: "boolean" },
        owner: { type: "string" },
        updatedBefore: { type: "string", description: "ISO 8601 time with offset: only tasks last updated before it" },
        search: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
    },
  },
];

/** What an audit needs from a task, without the results and links. */
function row(t: Task) {
  const phase = t.phases.find((p) => p.key === t.currentPhase);
  return {
    id: t.id,
    key: t.key,
    title: t.title,
    status: t.status,
    statusNote: t.statusNote,
    owner: t.owner,
    threadUrl: t.threadUrl,
    phasesDone: t.phasesDone,
    phasesTotal: t.phasesTotal,
    currentPhase: phase ? { key: phase.key, title: phase.title, status: phase.status } : null,
    stale: t.stale,
    staleAfterHours: t.staleAfterHours,
    updatedAt: t.updatedAt,
    resumeAt: t.resumeAt,
    closedAt: t.closedAt,
  };
}

/** Runs a task tool and returns its payload; null when the name is another tool. */
export async function callTaskTool(
  tasks: TaskStore,
  baseUrl: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const uiUrl = (id: string) => `${baseUrl}/tasks/${id}`;
  switch (name) {
    case "start_task": {
      const res = await tasks.startTask(StartTaskInputSchema.parse(args));
      return { ...res, uiUrl: uiUrl(res.task.id) };
    }
    case "update_task": {
      const { task: ref, ...rest } = z.object({ task: z.string().min(1) }).passthrough().parse(args);
      const task = await tasks.updateTask(ref, UpdateTaskInputSchema.parse(rest));
      return { task, uiUrl: uiUrl(task.id) };
    }
    case "get_task": {
      const task = await tasks.getTask(z.object({ task: z.string().min(1) }).parse(args).task);
      return { task, uiUrl: uiUrl(task.id) };
    }
    case "list_tasks":
{
      const { tasks: found, total } = await tasks.listTasks(ListTasksInputSchema.parse(args));
      return { tasks: found.map((t) => ({ ...row(t), uiUrl: uiUrl(t.id) })), total };
    }
    default:
      return null;
  }
}
