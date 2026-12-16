import type { ItemDetail, VectorItem } from "@vector/shared";
import { AlertCircle, PencilLine } from "lucide-react";
import { Fragment, useRef, useState } from "react";
import {
  actionsFor,
  answerAction,
  choiceLabels,
  decisionOpen,
  describeAnswer,
  type ItemAction,
} from "../lib/actions.ts";
import { timeAgo } from "../lib/format.ts";
import { describeOrigin, outcomeLabel } from "../lib/items.ts";
import { Priority } from "./Priority.tsx";
import { Body, Links } from "./Body.tsx";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "./ui/item";
import { Kbd } from "./ui/kbd";
import { Textarea } from "./ui/textarea";

const TONE: Record<ItemAction["tone"], { variant: "default" | "outline" | "ghost"; className?: string }> = {
  primary: { variant: "default" },
  neutral: { variant: "outline" },
  danger: { variant: "outline", className: "text-destructive hover:text-destructive" },
  quiet: { variant: "ghost", className: "text-muted-foreground" },
};

interface ItemCardProps {
  item: VectorItem | ItemDetail;
  onAct: (item: VectorItem, action: ItemAction, note?: string) => Promise<void>;
  compact?: boolean;
}

/**
 * One item: the question, its context and links, then its answers.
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
        className={`font-display font-semibold tracking-tight text-balance text-foreground ${
          compact ? "text-base leading-snug" : "text-xl leading-snug"
        }`}
      >
        {item.title}
      </h1>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <Priority severity={item.severity} />
        <span>{describeOrigin(item)}</span>
      </p>
      <p className="mt-2 max-w-[68ch] text-foreground">{item.summary}</p>

      {item.bodyMd && <Body source={item.bodyMd} />}
      <Links links={item.links} />

      {open && item.kind === "alert" && (item.status === "resolved" || item.status === "silenced") && (
        <Outcome item={item} latest={latest} />
      )}
      {open ? (
        <div className="mt-4">
          {isDecision && item.options.length > 0 && (
            <fieldset className="max-w-[68ch]">
              <legend className="sr-only">
                {item.multiSelect ? "Choose one or more" : "Choose one"}
              </legend>
              {item.multiSelect && (
                <p className="mb-1.5 text-sm text-muted-foreground">Choose one or more.</p>
              )}
              <ItemGroup className="overflow-hidden rounded-lg border bg-card">
                {item.options.map((opt, n) => {
                  const i = index++;
                  const content = (
                    <ItemContent className="gap-0.5">
                      <ItemTitle className={opt.style === "danger" ? "text-destructive" : undefined}>
                        {opt.label}
                        {opt.style === "primary" && (
                          <Badge variant="secondary" className="px-1.5 py-0 text-[0.6875rem] font-normal text-primary">
                            Recommended
                          </Badge>
                        )}
                      </ItemTitle>
                      {opt.description && <ItemDescription>{opt.description}</ItemDescription>}
                    </ItemContent>
                  );
                  return (
                    <Fragment key={opt.id}>
                      {n > 0 && <ItemSeparator />}
                      {item.multiSelect ? (
                        <Item
                          size="sm"
                          className="cursor-pointer rounded-none hover:bg-accent/50 has-[[data-checked]]:bg-accent"
                          render={<label />}
                        >
                          <ItemMedia className="self-start pt-0.5">
                            <Checkbox
                              data-action-index={i}
                              checked={picked.includes(opt.id)}
                              disabled={busy}
                              onCheckedChange={() => togglePick(opt.id)}
                            />
                          </ItemMedia>
                          {content}
                        </Item>
                      ) : (
                        <Item
                          size="sm"
                          className="rounded-none text-left hover:bg-accent/50"
                          render={<button
                            type="button"
                            data-action-index={i}
                            disabled={busy}
                            onClick={() => sendAnswer([opt.id])}
                          />}
                        >
                          <ItemMedia className="w-4 self-start pt-0.5 text-xs text-muted-foreground tabular-nums">
                            {i < 9 ? <Kbd>{i + 1}</Kbd> : null}
                          </ItemMedia>
                          {content}
                        </Item>
                      )}
                    </Fragment>
                  );
                })}
                <ItemSeparator />
                <Item
                  size="sm"
                  className="rounded-none text-left text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                  render={<button
                    type="button"
                    data-other-toggle
                    onClick={() => setOtherOpen((o) => !o)}
                    aria-expanded={otherOpen}
                  />}
                >
                  <ItemMedia className="w-4">
                    <PencilLine />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle className="font-normal">Something else</ItemTitle>
                  </ItemContent>
                </Item>
              </ItemGroup>
            </fieldset>
          )}

          {otherOpen && (
            <div className="mt-3 max-w-[68ch]">
              <label className="block">
                <span className="text-sm text-muted-foreground">
                  Your answer. The agent gets it word for word and follows it over any choice.
                </span>
                <Textarea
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
                  className="mt-1.5 min-h-0"
                />
              </label>
              {!item.multiSelect && (
                <Button size="sm" disabled={busy || !other.trim()} onClick={() => sendAnswer([])} className="mt-2">
                  Send answer
                </Button>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {isDecision && item.multiSelect && item.options.length > 0 && (
              <Button size="sm" disabled={busy || !canSendMulti} onClick={() => sendAnswer(picked)}>
                {picked.length > 1 ? `Send ${picked.length} choices` : "Send"}
              </Button>
            )}
            {actions.map((action) => (
              <Button
                key={action.id}
                size="sm"
                variant={TONE[action.tone].variant}
                className={TONE[action.tone].className}
                data-action-index={index++}
                disabled={busy}
                onClick={() => void run(action)}
              >
                {action.label}
              </Button>
            ))}
            {isDecision && item.options.length === 0 && !otherOpen && (
              <Button
                size="sm"
                variant="ghost"
                className="text-muted-foreground"
                data-other-toggle
                onClick={() => setOtherOpen(true)}
              >
                Something else
              </Button>
            )}
            {!noteOpen && (
              <Button
                size="sm"
                variant="ghost"
                className="text-muted-foreground"
                data-note-toggle
                onClick={() => setNoteOpen(true)}
              >
                Add a note
              </Button>
            )}
          </div>

          {noteOpen && (
            <label className="mt-3 block max-w-[68ch]">
              <span className="text-sm text-muted-foreground">
                Note for the agent. It is sent with your answer, word for word.
              </span>
              <Textarea
                autoFocus
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") (e.target as HTMLElement).blur();
                }}
                className="mt-1.5 min-h-0"
              />
            </label>
          )}

          {error && (
            <Alert variant="destructive" className="mt-3 max-w-[68ch]">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
      ) : (
        <Outcome item={item} latest={latest} />
      )}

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
      <p className="text-foreground">
        {label}
        {latest ? ` ${timeAgo(latest.createdAt)}` : ""}.
      </p>
      {answered && latest.answer && (
        <blockquote className="max-w-[68ch] border-l-2 border-primary pl-3 whitespace-pre-wrap text-foreground">
          {latest.answer}
        </blockquote>
      )}
      {latest?.note && (
        <blockquote className="max-w-[68ch] border-l-2 border-border pl-3 whitespace-pre-wrap text-ink-soft">
          {latest.note}
        </blockquote>
      )}
    </div>
  );
}
