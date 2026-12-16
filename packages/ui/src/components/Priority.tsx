import type { Severity } from "@vector/shared";
import { priority } from "../lib/items.ts";
import { cn } from "cn";
import { Badge } from "./ui/badge";

const TONE = {
  urgent: "border-transparent bg-destructive text-white dark:text-background",
  high: "border-destructive/40 text-destructive",
  normal: "border-border text-ink-soft",
  low: "border-border text-muted-foreground",
} as const;

/** The item's priority, from its severity: P0 Urgent, P1 High, P2 Normal, Info Low. */
export function Priority({ severity, className }: { severity: Severity; className?: string }) {
  const p = priority(severity);
  return (
    <Badge
      variant="outline"
      title={`${p.label} priority`}
      className={cn("px-1.5 py-0 font-mono text-[0.6875rem] leading-4 tabular-nums", TONE[p.tone], className)}
    >
      {p.code}
      <span className="font-sans">{p.label}</span>
    </Badge>
  );
}
