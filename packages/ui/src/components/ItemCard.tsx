import type { ItemDetail, VectorItem } from "@vector/shared";
import { AlertCircle } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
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
import {
  Questionnaire,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "./ui/questionnaire";
import { Textarea } from "./ui/textarea";

/** Form field name for the answer: the chosen option ids and any typed text. */
const ANSWER = "answer";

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
  const [typed, setTyped] = useState("");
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

  const sendAnswer = (optionIds: string[], answer?: string) =>
    void run(answerAction(item, optionIds, answer?.trim() || undefined));

  const hasOptions = isDecision && item.options.length > 0;
  // Vector sends the checked options and the typed answer together. The
  // questionnaire posts the typed answer only while it counts it as the
  // selected answer, so the text comes from our own state.
  const submitChoices = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // The controls stay enabled while sending: disabling them makes the
    // questionnaire count the item as unanswered and flash its error.
    if (busy) return;
    const ids = new Set(item.options.map((o) => o.id));
    const chosen = new FormData(e.currentTarget)
      .getAll(ANSWER)
      .map(String)
      .filter((v) => ids.has(v));
    const answer = typed.trim();
    if (chosen.length === 0 && !answer) {
      setError("Choose an option or type an answer.");
      return;
    }
    sendAnswer(chosen, answer);
  };
  // Digits 1–9 pick options (the questionnaire numbers them); actions follow.
  let index = hasOptions ? item.options.length : 0;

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
        <AnswerForm withOptions={hasOptions} onSubmit={submitChoices}>
          {hasOptions && (
            <QuestionnaireItem name={ANSWER} multiple={item.multiSelect} required className="max-w-[68ch]">
              <QuestionnaireTitle className="sr-only">
                {item.multiSelect ? "Choose one or more" : "Choose one"}
              </QuestionnaireTitle>
              <QuestionnaireDescription>
                {item.multiSelect
                  ? "Choose one or more, or type your own answer."
                  : "Choose one, or type your own answer."}
              </QuestionnaireDescription>
              <QuestionnaireChoices>
                {item.options.map((opt, i) => (
                  <QuestionnaireChoice key={opt.id} value={opt.id} data-action-index={i}>
                    <span
                      className={`flex flex-wrap items-center gap-2 font-medium ${
                        opt.style === "danger" ? "text-destructive" : ""
                      }`}
                    >
                      {opt.label}
                      {opt.style === "primary" && <Badge variant="secondary">Recommended</Badge>}
                    </span>
                    {opt.description && (
                      <QuestionnaireChoiceDescription>{opt.description}</QuestionnaireChoiceDescription>
                    )}
                  </QuestionnaireChoice>
                ))}
                <QuestionnaireInput
                  aria-label="Your own answer"
                  onChange={(e) => setTyped(e.target.value)}
                  placeholder="Something else? Type it. It overrides any choice."
                />
              </QuestionnaireChoices>
              <QuestionnaireError />
            </QuestionnaireItem>
          )}

          {otherOpen && !hasOptions && (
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
                      sendAnswer([], other);
                    }
                  }}
                  className="mt-1.5 min-h-0"
                />
              </label>
              <Button size="sm" disabled={busy || !other.trim()} onClick={() => sendAnswer([], other)} className="mt-2">
                Send answer
              </Button>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {hasOptions && (
              <QuestionnaireSubmit size="sm" disabled={busy}>
                Send
              </QuestionnaireSubmit>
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
        </AnswerForm>
      ) : (
        <Outcome item={item} latest={latest} />
      )}
    </article>
  );
}

/**
 * Decisions with options answer through a questionnaire form: digits pick
 * an option, Enter sends. Everything else needs no form.
 */
function AnswerForm({
  withOptions,
  onSubmit,
  children,
}: {
  withOptions: boolean;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  children: React.ReactNode;
}) {
  if (!withOptions) return <div className="mt-4">{children}</div>;
  return (
    <Questionnaire
      ref={dispatchSubmit}
      shortcuts="numbers"
      onSubmit={onSubmit}
      onClickCapture={(e) => {
        if (!(e.target instanceof Element) || !e.target.closest("button[type=submit]")) return;
        e.preventDefault();
        e.currentTarget.requestSubmit();
      }}
      className="mt-4 gap-0"
    >
      {children}
    </Questionnaire>
  );
}

/**
 * MCP hosts sandbox the view without allow-forms, which blocks a native
 * form submission before its submit event fires. The answer never leaves
 * the page, so fire the submit event directly; the questionnaire's own
 * validation and our handler run as usual.
 */
function dispatchSubmit(form: HTMLFormElement | null) {
  if (!form) return;
  form.requestSubmit = () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  };
}

function Outcome({ item, latest }: { item: VectorItem; latest: ItemDetail["latestResolution"] }) {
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
