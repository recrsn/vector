import type { ItemDetail, VectorItem } from "@vector/shared";
import { clockTime, dayLabel, formatValue, humanize } from "../lib/format.ts";
import { Markdown } from "./Markdown.tsx";

function isDetail(item: VectorItem | ItemDetail): item is ItemDetail {
  return "events" in item;
}

/**
 * Second and third disclosure levels for an item.
 * "More context" holds what helps a person decide.
 * "Technical details" holds identifiers and the event trail.
 */
export function Context({
  item,
  showBody = true,
}: {
  item: VectorItem | ItemDetail;
  /** False when the card already shows the body above. */
  showBody?: boolean;
}) {
  const metadata = Object.entries(item.metadata);
  const body = showBody ? item.bodyMd : null;
  const hasContext = Boolean(body) || item.links.length > 0 || metadata.length > 0;

  return (
    <div className="mt-5 space-y-2.5">
      {hasContext && (
        <details className="disclosure">
          <summary data-context-toggle>More context</summary>
          <div className="mt-3 space-y-4 border-l border-line pl-4">
            {body && <Markdown source={body} className="max-w-[68ch]" />}

            {metadata.length > 0 && (
              <dl className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-[minmax(8rem,auto)_1fr]">
                {metadata.map(([key, raw]) => {
                  const value = formatValue(raw);
                  return (
                    <div key={key} className="contents">
                      <dt className="text-sm text-muted">{humanize(key)}</dt>
                      <dd className="min-w-0 text-ink">
                        {value.code ? (
                          <pre className="overflow-x-auto rounded-lg bg-surface p-3 font-mono text-xs text-ink-soft">
                            {value.text}
                          </pre>
                        ) : (
                          <span className="break-words">{value.text}</span>
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}

            {item.links.length > 0 && (
              <ul className="space-y-1.5">
                {item.links.map((link) => (
                  <li key={`${link.label}-${link.url}`}>
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      className="link-quiet text-ink-soft"
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      )}

      <details className="disclosure">
        <summary>Technical details</summary>
        <div className="mt-3 space-y-4 border-l border-line pl-4 text-sm">
          {isDetail(item) && item.events.length > 0 && (
            <ol className="space-y-2">
              {item.events.map((ev) => (
                <li key={ev.id} className="flex gap-4">
                  <span
                    className="w-28 shrink-0 text-muted tabular-nums"
                    title={ev.createdAt}
                  >
                    {dayLabel(ev.createdAt) === "Today"
                      ? clockTime(ev.createdAt)
                      : `${dayLabel(ev.createdAt)}, ${clockTime(ev.createdAt)}`}
                  </span>
                  <span className="text-ink-soft">{ev.message}</span>
                </li>
              ))}
            </ol>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
            <dt className="text-muted">Item</dt>
            <dd className="font-mono text-xs leading-5 break-all text-ink-soft">{item.id}</dd>
            <dt className="text-muted">Revision</dt>
            <dd className="tabular-nums text-ink-soft">{item.revision}</dd>
            {item.dedupeKey && (
              <>
                <dt className="text-muted">Dedupe key</dt>
                <dd className="font-mono text-xs leading-5 break-all text-ink-soft">
                  {item.dedupeKey}
                </dd>
              </>
            )}
          </dl>
        </div>
      </details>
    </div>
  );
}
