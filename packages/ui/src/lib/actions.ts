import type { AlertCloseReason, VectorItem } from "@vector/shared";

export type ActionTone = "primary" | "neutral" | "danger" | "quiet";

export type ActionIntent =
  | {
      type: "resolve";
      action: "approved" | "denied" | "held" | "answered";
      optionIds?: string[];
      answer?: string;
    }
  | {
      type: "status";
      status: "firing" | "acknowledged" | "resolved" | "silenced" | "archived";
      /** Why the alert is closed. Only with status "resolved". */
      reason?: AlertCloseReason;
    };

export interface ItemAction {
  id: string;
  label: string;
  /** Past-tense confirmation, e.g. "Approved". Same verb as the label. */
  doneLabel: string;
  tone: ActionTone;
  intent: ActionIntent;
}

/** A decision the person can still answer. */
export function decisionOpen(item: VectorItem): boolean {
  return item.kind === "decision" && (item.status === "pending" || item.status === "held");
}

/** Labels of the chosen options, in the decision's order. */
export function choiceLabels(item: VectorItem, optionIds: string[]): string[] {
  return item.options.filter((o) => optionIds.includes(o.id)).map((o) => o.label);
}

function quoteList(labels: string[]): string {
  const q = labels.map((l) => `“${l}”`);
  if (q.length <= 2) return q.join(" and ");
  return `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
}

/** A short sentence for an answer, e.g. Chose “Canary” and “Blue-green”. */
export function describeAnswer(choices: string[], answer: string | null | undefined): string {
  if (choices.length > 0) return `Chose ${quoteList(choices)}`;
  if (answer) return "Answered in their own words";
  return "Answered";
}

/** An action that sends an answer built by the decision controls. */
export function answerAction(item: VectorItem, optionIds: string[], answer?: string): ItemAction {
  return {
    id: "answer",
    label: "Send",
    doneLabel: describeAnswer(choiceLabels(item, optionIds), answer),
    tone: "primary",
    intent: { type: "resolve", action: "answered", optionIds, answer },
  };
}

/** Approve and Deny: the choices of a decision without options. */
export const VERDICTS: ItemAction[] = [
  {
    id: "approve",
    label: "Approve",
    doneLabel: "Approved",
    tone: "primary",
    intent: { type: "resolve", action: "approved" },
  },
  {
    id: "deny",
    label: "Deny",
    doneLabel: "Denied",
    tone: "danger",
    intent: { type: "resolve", action: "denied" },
  },
];

/**
 * Decision actions outside the answer form: Hold, while pending. The
 * answer itself (an option, Approve or Deny, or typed text) goes through
 * the questionnaire.
 */
export function decisionActions(item: VectorItem): ItemAction[] {
  if (!decisionOpen(item) || item.status !== "pending") return [];
  return [
    {
      id: "hold",
      label: "Hold for later",
      doneLabel: "Put on hold",
      tone: "quiet",
      intent: { type: "resolve", action: "held" },
    },
  ];
}

/** The status actions a person can take on an alert or update. */
export function actionsFor(item: VectorItem): ItemAction[] {
  if (item.kind === "decision") return decisionActions(item);

  if (item.kind === "alert") {
    if (item.status === "silenced") {
      return [
        {
          id: "unsilence",
          label: "Unsilence",
          doneLabel: "Unsilenced",
          tone: "neutral",
          intent: { type: "status", status: "firing" },
        },
      ];
    }
    if (item.status === "resolved") {
      return [
        {
          id: "reopen",
          label: "Reopen",
          doneLabel: "Reopened",
          tone: "quiet",
          intent: { type: "status", status: "firing" },
        },
      ];
    }
    const actions: ItemAction[] = [
      {
        id: "resolve",
        label: "Mark resolved",
        doneLabel: "Marked resolved",
        tone: "primary",
        intent: { type: "status", status: "resolved" },
      },
    ];
    if (item.status === "firing") {
      actions.push({
        id: "ack",
        label: "Acknowledge",
        doneLabel: "Acknowledged",
        tone: "neutral",
        intent: { type: "status", status: "acknowledged" },
      });
    }
    actions.push({
      id: "false-alarm",
      label: "False alarm",
      doneLabel: "Closed as a false alarm",
      tone: "neutral",
      intent: { type: "status", status: "resolved", reason: "false_alarm" },
    });
    actions.push({
      id: "silence",
      label: "Silence",
      doneLabel: "Silenced",
      tone: "quiet",
      intent: { type: "status", status: "silenced" },
    });
    return actions;
  }

  if (item.status === "open") {
    return [
      {
        id: "archive",
        label: "Archive",
        doneLabel: "Archived",
        tone: "neutral",
        intent: { type: "status", status: "archived" },
      },
    ];
  }
  return [];
}
