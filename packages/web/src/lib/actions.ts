import type { VectorItem } from "@vector/shared";

export type ActionTone = "primary" | "neutral" | "danger" | "quiet";

export type ActionIntent =
  | {
      type: "resolve";
      action: "approved" | "denied" | "held" | "custom";
      optionId?: string;
    }
  | { type: "status"; status: "acknowledged" | "resolved" | "silenced" | "archived" };

export interface ItemAction {
  id: string;
  label: string;
  /** Past-tense confirmation, e.g. "Approved". Same verb as the label. */
  doneLabel: string;
  tone: ActionTone;
  intent: ActionIntent;
}

/** The actions a person can take on an item in its current state. */
export function actionsFor(item: VectorItem): ItemAction[] {
  if (item.kind === "decision") {
    if (item.status !== "pending" && item.status !== "held") return [];
    const actions: ItemAction[] = [];
    if (item.options.length > 0) {
      const hasPrimary = item.options.some((o) => o.style === "primary");
      item.options.forEach((opt, i) => {
        const tone: ActionTone =
          opt.style ?? (!hasPrimary && i === 0 ? "primary" : "neutral");
        actions.push({
          id: `option:${opt.id}`,
          label: opt.label,
          doneLabel: `Chose “${opt.label}”`,
          tone,
          intent: { type: "resolve", action: "custom", optionId: opt.id },
        });
      });
    } else {
      actions.push(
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
      );
    }
    if (item.status === "pending") {
      actions.push({
        id: "hold",
        label: "Hold for later",
        doneLabel: "Put on hold",
        tone: "quiet",
        intent: { type: "resolve", action: "held" },
      });
    }
    return actions;
  }

  if (item.kind === "alert") {
    if (item.status === "resolved" || item.status === "silenced") return [];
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
