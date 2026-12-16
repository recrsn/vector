import type { ItemDetail, VectorItem } from "@vector/shared";
import { useLayoutEffect, useRef, useState } from "react";
import {
  actionsFor,
  answerAction,
  choiceLabels,
  decisionOpen,
  describeAnswer,
  type ItemAction,
} from "../lib/actions.ts";
import { timeAgo } from "../lib/format.ts";
import { describeOrigin, outcomeLabel, priority } from "../lib/items.ts";
import { Context } from "./Context.tsx";
import { Markdown } from "./Markdown.tsx";

const TONE_CLASS: Record<ItemAction["tone"], string> = {
  primary: "btn btn-primary",
  neutral: "btn btn-neutral",
  danger: "btn btn-danger",
  quiet: "btn btn-quiet",
};

interface ItemCardProps {
  item: VectorItem | ItemDetail;
  onAct: (item: VectorItem, action: ItemAction, note?: string) => Promise<void>;
  compact?: boolean;
}

/** Long context starts clamped, with a way to read all of it. */
function Body({ source }: { source: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setOverflows(el.scrollHeight > el.clientHeight + 4);
  }, [source]);

  return (
    <div className="mt-3 max-w-[68ch]">
      <div ref={ref} className={`relative ${open ? "" : "max-h-72 overflow-hidden"}`}>
        <Markdown source={source} />
        {overflows && !open && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[var(--card-bg,var(--canvas))] to-transparent" />
        )}
      </div>
      {overflows && (
        <button type="button" onClick={() => setOpen((o) => !o)} className="link-quiet mt-1 text-sm">
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

/**
 * One item: the question, its context and its answers, then
 * "More context" and "Technical details" behind disclosures.
 * Callers pass key={item.id} so local state resets per item.
 */
export function ItemCard({ item, onAct, compact = false }: ItemCardProps) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [otherOpen, setOtherOpen] = useState(false);
  const [other, setOther] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDecision = item.kind === "decision";
  const open = isDecision ? decisionOpen(item) : actionsFor(item).length > 0;
  const actions = actionsFor(item);
  const prio = priority(item.severity);
  const latest = "latestResolution" in item ? item.latestResolution : null;

  // Guard against a double-click landing on the next item's buttons.
  const mountedAt = useRef(Date.now());

  const run = async (action: ItemAction) => {
    if (Date.now() - mountedAt.current < 400) return;
    setBusy(true);
    setError(null);
    try {
      await onAct(item, action, note.trim() || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action was not saved.");
    } finally {
      setBusy(false);
    }
  };

  const sendAnswer = (optionIds: string[]) =>
    void run(answerAction(item, optionIds, other.trim() || undefined));

  const togglePick = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const canSendMulti = picked.length > 0 || other.trim().length > 0;
  let index = 0;

  return (
    <article className="settle" aria-labelledby={`title-${item.id}`}>
      <h1
        id={`title-${item.id}`}
        className={`font-display font-semibold tracking-tight text-balance text-ink ${
          compact ? "text-base leading-snug" : "text-xl leading-snug"
        }`}
      >
        {item.title}
      </h1>
      <p className="mt-1 text-sm text-muted">
        {prio && <span className={prio.urgent ? "font-medium text-urgent" : "font-medium text-ink-soft"}>{prio.text} · </span>}
        {describeOrigin(item)}
      </p>
      <p className="mt-2 max-w-[68ch] text-ink">{item.summary}</p>

      {isDecision && item.bodyMd && <Body source={item.bodyMd} />}

      {open ? (
        <div className="mt-4">
          {isDecision && item.options.length > 0 && (
            <fieldset className="max-w-[68ch]">
              <legend className="sr-only">
                {item.multiSelect ? "Choose one or more" : "Choose one"}
              </legend>
              {item.multiSelect && (
                <p className="mb-1.5 text-sm text-muted">Choose one or more.</p>
              )}
              <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
                {item.options.map((opt) => {
                  const i = index++;
                  const recommended = opt.style === "primary";
                  const body = (
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block font-medium ${opt.style === "danger" ? "text-urgent" : "text-ink"}`}
                      >
                        {opt.label}
                        {recommended && (
                          <span className="ml-2 align-[1px] text-xs font-normal text-accent">Recommended</span>
                        )}
                      </span>
                      {opt.description && (
                        <span className="mt-0.5 block text-sm text-muted">{opt.description}</span>
                      )}
                    </span>
                  );
                  return (
                    <li key={opt.id}>
                      {item.multiSelect ? (
                        <label className="option-row">
                          <input
                            type="checkbox"
                            data-action-index={i}
                            checked={picked.includes(opt.id)}
                            disabled={busy}
                            onChange={() => togglePick(opt.id)}
                            className="mt-1 size-4 shrink-0 accent-[var(--accent)]"
                          />
                          {body}
                        </label>
                      ) : (
                        <button
                          type="button"
                          data-action-index={i}
                          disabled={busy}
                          onClick={() => sendAnswer([opt.id])}
                          className="option-row w-full text-left"
                        >
                          <span aria-hidden className="mt-0.5 w-4 shrink-0 text-xs text-muted tabular-nums">
                            {i < 9 ? i + 1 : ""}
                          </span>
                          {body}
                        </button>
                      )}
                    </li>
                  );
                })}
                <li>
                  <button
                    type="button"
                    data-other-toggle
                    onClick={() => setOtherOpen((o) => !o)}
                    aria-expanded={otherOpen}
                    className="option-row w-full text-left text-muted hover:text-ink"
                  >
                    <span aria-hidden className="mt-0.5 w-4 shrink-0 text-xs">…</span>
                    <span>Something else</span>
                  </button>
                </li>
              </ul>
            </fieldset>
          )}

          {otherOpen && (
            <div className="mt-3 max-w-[68ch]">
              <label className="block">
                <span className="text-sm text-muted">
                  Your answer. The agent gets it word for word and follows it over any choice.
                </span>
                <textarea
                  autoFocus
                  rows={3}
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") (e.target as HTMLElement).blur();
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && other.trim()) {
                      e.preventDefault();
                      sendAnswer(item.multiSelect ? picked : []);
                    }
                  }}
                  className="field mt-1.5"
                />
              </label>
              {!item.multiSelect && (
                <button
                  type="button"
                  disabled={busy || !other.trim()}
                  onClick={() => sendAnswer([])}
                  className="btn btn-primary mt-2"
                >
                  Send answer
                </button>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {isDecision && item.multiSelect && item.options.length > 0 && (
              <button
                type="button"
                disabled={busy || !canSendMulti}
                onClick={() => sendAnswer(picked)}
                className="btn btn-primary"
              >
                {picked.length > 1 ? `Send ${picked.length} choices` : "Send"}
              </button>
            )}
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                data-action-index={index++}
                disabled={busy}
                onClick={() => void run(action)}
                className={TONE_CLASS[action.tone]}
              >
                {action.label}
              </button>
            ))}
            {isDecision && item.options.length === 0 && !otherOpen && (
              <button
                type="button"
                data-other-toggle
                onClick={() => setOtherOpen(true)}
                className="btn btn-quiet"
              >
                Something else
              </button>
            )}
            {!noteOpen && (
              <button
                type="button"
                data-note-toggle
                onClick={() => setNoteOpen(true)}
                className="btn btn-quiet"
              >
                Add a note
              </button>
            )}
          </div>

          {noteOpen && (
            <label className="mt-3 block max-w-[68ch]">
              <span className="text-sm text-muted">
                Note for the agent. It is sent with your answer, word for word.
              </span>
              <textarea
                autoFocus
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") (e.target as HTMLElement).blur();
                }}
                className="field mt-1.5"
              />
            </label>
          )}

          {error && (
            <p role="alert" className="mt-3 text-sm text-urgent">
              {error}
            </p>
          )}
        </div>
      ) : (
        <Outcome item={item} latest={latest} />
      )}

      <Context item={item} showBody={!isDecision} />
    </article>
  );
}

function Outcome({
  item,
  latest,
}: {
  item: VectorItem;
  latest: ItemDetail["latestResolution"];
}) {
  const answered = item.status === "answered" && latest;
  const label = answered
    ? describeAnswer(choiceLabels(item, latest.optionIds), latest.answer)
    : outcomeLabel(item.status);
  return (
    <div className="mt-4 space-y-2">
      <p className="text-ink">
        {label}
        {latest ? ` ${timeAgo(latest.createdAt)}` : ""}.
      </p>
      {answered && latest.answer && (
        <blockquote className="max-w-[68ch] border-l-2 border-accent pl-3 whitespace-pre-wrap text-ink">
          {latest.answer}
        </blockquote>
      )}
      {latest?.note && (
        <blockquote className="max-w-[68ch] border-l-2 border-line pl-3 whitespace-pre-wrap text-ink-soft">
          {latest.note}
        </blockquote>
      )}
    </div>
  );
}
