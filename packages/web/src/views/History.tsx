import type { LedgerEntry } from "../api.ts";
import { describeAnswer } from "@vector/ui/lib/actions.ts";
import { clockTime, dayLabel, humanize } from "@vector/ui/lib/format.ts";

function describeAction(entry: LedgerEntry): string {
  if (entry.action === "answered") return describeAnswer(entry.choices, entry.answer);
  if (entry.action === "held") return "Put on hold";
  if (entry.action === "resolved") return "Marked resolved";
  return humanize(entry.action);
}

export function History({
  entries,
  onOpen,
}: {
  entries: LedgerEntry[];
  onOpen: (itemId: string) => void;
}) {
  const groups = new Map<string, LedgerEntry[]>();
  for (const entry of entries) {
    const label = dayLabel(entry.createdAt);
    const list = groups.get(label) ?? [];
    list.push(entry);
    groups.set(label, list);
  }

  return (
    <div className="settle">
      <h1 className="font-display text-xl leading-tight font-semibold tracking-tight">History</h1>
      <p className="mt-2 text-ink-soft">Every answer and status change, in the order it happened.</p>

      {entries.length === 0 ? (
        <p className="mt-6 text-muted">Nothing yet. Your answers will be kept here.</p>
      ) : (
        [...groups.entries()].map(([label, list]) => (
          <section key={label} className="mt-6">
            <h2 className="text-sm text-muted">{label}</h2>
            <ol className="mt-2">
              {list.map((entry) => (
                <li key={entry.id} className="border-b border-line last:border-b-0">
                  <button
                    type="button"
                    onClick={() => onOpen(entry.itemId)}
                    className="group flex w-full items-baseline gap-4 py-2.5 text-left"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-ink-soft group-hover:text-ink">
                        <span className="text-ink">{describeAction(entry)}</span>{" "}
                        {entry.itemTitle}
                      </span>
                      {entry.answer && (
                        <span className="mt-1 block max-w-[62ch] text-sm whitespace-pre-wrap text-ink-soft">
                          “{entry.answer}”
                        </span>
                      )}
                      {entry.note && (
                        <span className="mt-1 block max-w-[62ch] text-sm text-muted">{entry.note}</span>
                      )}
                    </span>
                    <span className="shrink-0 text-sm text-muted tabular-nums" title={entry.createdAt}>
                      {clockTime(entry.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        ))
      )}
    </div>
  );
}
