import type { ScoutRunDetail, ScoutThread, ScoutThreadMessage } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Bubble, BubbleContent } from "@vector/ui/components/ui/bubble";
import { Button } from "@vector/ui/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@vector/ui/components/ui/input-group";
import { Message, MessageContent } from "@vector/ui/components/ui/message";
import { Spinner } from "@vector/ui/components/ui/spinner";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@vector/ui/components/ui/trace";
import { cn } from "cn";
import { ArrowUp, Check, CircleAlert, CircleCheck, Minus, Square, Wrench } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { fetchScoutRun } from "../api.ts";
import { useApp } from "../app-context.ts";
import { useThreadStream } from "../lib/thread-stream.ts";
import { RunActivity } from "./RunActivity.tsx";

/** A run of tool calls shows as one collapsible line. */
type Block = { kind: "message"; message: ScoutThreadMessage } | { kind: "tools"; seq: number; lines: string[] };

function blocks(messages: ScoutThreadMessage[]): Block[] {
  const out: Block[] = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (m.role === "tool") {
      if (last?.kind === "tools") last.lines.push(m.text);
      else out.push({ kind: "tools", seq: m.seq, lines: [m.text] });
    } else {
      out.push({ kind: "message", message: m });
    }
  }
  return out;
}

function ToolRun({ lines }: { lines: string[] }) {
  const title = lines.length === 1 ? lines[0]! : `${lines.at(-1)}, and ${lines.length - 1} more ${lines.length === 2 ? "step" : "steps"}`;
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <Wrench />
            </TraceIcon>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <ol className="mt-1.5 grid gap-1 border-l pl-3 text-xs text-muted-foreground">
            {lines.map((line, i) => (
              <li key={i} className="break-words">
                {line}
              </li>
            ))}
          </ol>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

/** The agent's question, with its options as buttons. A click answers it. */
function QuestionCard({
  message,
  answer,
  canAnswer,
  onAnswer,
}: {
  message: ScoutThreadMessage;
  /** The person's next message, once they answered. */
  answer: string | null;
  canAnswer: boolean;
  onAnswer: (text: string) => void;
}) {
  const options = message.data?.options ?? [];
  const multi = message.data?.multiSelect ?? false;
  const [picked, setPicked] = useState<string[]>([]);
  const answered = answer !== null;
  const chosen = (label: string) => (answered ? answer.split(/,\s*/).includes(label) : picked.includes(label));

  return (
    <div className="grid gap-3 rounded-2xl border bg-card p-4">
      <p className="font-medium">{message.text}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <button
            key={o.label}
            type="button"
            disabled={answered || !canAnswer}
            aria-pressed={chosen(o.label)}
            onClick={() => {
              if (!multi) onAnswer(o.label);
              else setPicked((p) => (p.includes(o.label) ? p.filter((x) => x !== o.label) : [...p, o.label]));
            }}
            className={cn(
              "grid gap-0.5 rounded-xl border px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/30",
              chosen(o.label) ? "border-primary bg-primary/5" : "hover:bg-muted",
              "disabled:cursor-default disabled:hover:bg-transparent",
              answered && !chosen(o.label) && "opacity-50",
            )}
          >
            <span className="flex items-center gap-1.5 font-medium">
              {chosen(o.label) && <Check className="size-3.5 text-primary" />}
              {o.label}
            </span>
            {o.description && <span className="text-xs text-muted-foreground">{o.description}</span>}
          </button>
        ))}
      </div>
      {multi && !answered && (
        <Button size="sm" className="w-fit" disabled={!picked.length || !canAnswer} onClick={() => onAnswer(picked.join(", "))}>
          Send {picked.length ? `${picked.length} ${picked.length === 1 ? "choice" : "choices"}` : "choices"}
        </Button>
      )}
      {!answered && <p className="text-xs text-muted-foreground">Or type your own answer below.</p>}
    </div>
  );
}

const RUN_DONE = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

/** A run the agent started, live until it finishes. */
function RunCard({ scoutName, runId, reason }: { scoutName: string | null; runId: string; reason: string | null }) {
  const { scoutReloads } = useApp();
  const [run, setRun] = useState<ScoutRunDetail | null>(null);
  useEffect(() => {
    if (!scoutName) return;
    let cancelled = false;
    fetchScoutRun(scoutName, runId)
      .then((r) => {
        if (!cancelled) setRun(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [scoutName, runId, scoutReloads]);

  const done = run ? RUN_DONE.has(run.status) : false;
  const ok = run?.status === "succeeded";
  return (
    <div className="grid gap-3 rounded-2xl border p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        {!done ? <Spinner className="text-primary" /> : ok ? <CircleCheck className="size-4 text-primary" /> : <CircleAlert className="size-4 text-destructive" />}
        {!run ? "Run" : !done ? "Run in progress" : ok ? "Run finished" : `Run ${run.status}`}
      </div>
      {reason && <p className="text-sm text-muted-foreground">Asked to check: {reason}</p>}
      {!done && run && <RunActivity log={run.log.slice(-6)} active />}
      {done && run?.error && <p className="text-sm whitespace-pre-wrap text-destructive">{run.error}</p>}
      {done && run?.resultText && <Markdown source={run.resultText} className="text-sm" />}
      {done && run && run.outputs.itemIds.length > 0 && (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <span className="text-muted-foreground">It reported</span>
          {run.outputs.itemIds.map((id) => (
            <Link key={id} to={`/items/${id}`} className="text-primary underline-offset-2 hover:underline">
              {id}
            </Link>
          ))}
        </p>
      )}
    </div>
  );
}

function ThreadMessage({ message }: { message: ScoutThreadMessage }) {
  if (message.role === "person") {
    return (
      <Message align="end">
        <MessageContent>
          <Bubble variant="secondary" align="end">
            <BubbleContent className="whitespace-pre-wrap">{message.text}</BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    );
  }
  if (message.role === "error") {
    return (
      <Message>
        <MessageContent>
          <Bubble variant="destructive">
            <BubbleContent className="whitespace-pre-wrap">{message.text}</BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    );
  }
  return <Markdown source={message.text} className="text-[0.9375rem] leading-relaxed text-foreground" />;
}

/**
 * The setup conversation: the person's messages, the agent's replies as
 * they stream, its questions as buttons, and its test runs as they happen.
 */
export function ScoutConversation({
  thread,
  placeholder,
  empty,
  dock,
  floating = false,
  panelHeader,
  since = 0,
  onSend,
  onStop,
  onMinimize,
}: {
  /** Null until the first message starts a thread. */
  thread: ScoutThread | null;
  placeholder: string;
  /** Shown before the first message. */
  empty?: ReactNode;
  /** Docked above the message box, such as the scout's summary. */
  dock?: ReactNode;
  /**
   * Floating over another page: the messages open in a panel above the box
   * that scrolls on its own, and the page does not follow new content.
   */
  floating?: boolean;
  /** Floating only: the top row of the message panel. */
  panelHeader?: ReactNode;
  /** Show only messages after this seq, such as those sent since the page opened. */
  since?: number;
  onSend: (message: string) => Promise<void>;
  onStop: () => Promise<void>;
  /** Floating only: fold the box into a button. */
  onMinimize?: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const messages = (thread?.messages ?? []).filter((m) => m.seq > since);
  const running = thread?.status === "running";
  const live = useThreadStream(thread?.id, messages.length);
  const list = blocks(messages);

  const submit = async (message: string) => {
    const trimmed = message.trim();
    if (!trimmed || running || sending) return;
    setSending(true);
    try {
      await onSend(trimmed);
      setText("");
    } catch {
      // The route shows the error; keep the text so it can be sent again.
    } finally {
      setSending(false);
    }
  };

  // Follow new content, unless the person has scrolled up to read. The page
  // scrolls the window; floating, the panel scrolls itself.
  const panelRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    if (floating) return;
    const onScroll = () => {
      atBottom.current = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [floating]);
  useLayoutEffect(() => {
    if (!atBottom.current) return;
    if (!floating) window.scrollTo({ top: document.documentElement.scrollHeight });
    else if (panelRef.current) panelRef.current.scrollTop = panelRef.current.scrollHeight;
  }, [floating, messages.length, live.text, live.tool, running]);

  // A question counts as answered once the person writes after it.
  const answerAfter = (seq: number) => messages.find((m) => m.seq > seq && m.role === "person")?.text ?? null;

  return (
    <div className={cn("flex flex-col", floating ? "gap-2" : "min-h-[60dvh]")}>
      {(!floating || list.length > 0 || running) && (
        <div
          className={cn(
            floating &&
              "flex max-h-[min(55dvh,36rem)] flex-col overflow-hidden rounded-3xl border border-border/60 bg-popover/85 shadow-[0_16px_48px_-12px_rgb(0_0_0/0.6)] backdrop-blur-xl backdrop-saturate-150 animate-in fade-in-0 slide-in-from-bottom-2 duration-200 motion-reduce:animate-none",
          )}
        >
          {floating && panelHeader}
          <div
            ref={panelRef}
            onScroll={(e) => {
              if (!floating) return;
              const el = e.currentTarget;
              atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
            }}
            className={cn(floating && "overflow-y-auto overscroll-contain px-4 pb-4")}
          >
            <ol className={cn("grid flex-1 content-start gap-5", floating ? "pt-1" : "pt-2 pb-6")}>
              {list.length === 0 && empty && <li>{empty}</li>}
              {list.map((b) => (
                <li key={b.kind === "message" ? b.message.seq : `t${b.seq}`} className="min-w-0">
                  {b.kind === "tools" ? (
                    <ToolRun lines={b.lines} />
                  ) : b.message.role === "question" ? (
                    <QuestionCard
                      message={b.message}
                      answer={answerAfter(b.message.seq)}
                      canAnswer={!running && !sending}
                      onAnswer={(a) => void submit(a)}
                    />
                  ) : b.message.role === "run" && b.message.data?.runId ? (
                    <RunCard scoutName={thread?.scoutName ?? null} runId={b.message.data.runId} reason={b.message.data.reason ?? null} />
                  ) : (
                    <ThreadMessage message={b.message} />
                  )}
                </li>
              ))}
              {running && (
                <li>
                  {live.text ? (
                    <Markdown source={live.text} className="text-[0.9375rem] leading-relaxed text-foreground" />
                  ) : (
                    <Trace>
                      <TraceLine status="running">
                        <TraceIcon>
                          <Spinner />
                        </TraceIcon>
                        <TraceTitle>{live.tool ?? "Thinking"}</TraceTitle>
                      </TraceLine>
                    </Trace>
                  )}
                </li>
              )}
            </ol>
          </div>
        </div>
      )}

      <form
        className={cn("grid gap-2", !floating && "sticky bottom-0 bg-gradient-to-t from-background from-85% to-transparent pt-6 pb-4")}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(text);
        }}
      >
        {dock}
        {floating ? (
          <InputGroup className="items-end rounded-[1.75rem] border-border/60 bg-popover/85 dark:bg-secondary/85 shadow-[0_12px_40px_-8px_rgb(0_0_0/0.55),0_2px_8px_rgb(0_0_0/0.25)] backdrop-blur-xl backdrop-saturate-150">
            <InputGroupTextarea
              aria-label="Message to Claude"
              placeholder={running ? "Claude is working. You can stop it." : placeholder}
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit(text);
                }
              }}
              className="max-h-40 min-h-0 py-3.5 pl-5 text-[0.9375rem]"
            />
            <InputGroupAddon align="inline-end" className="self-end pb-2 pr-2">
              {onMinimize && (
                <InputGroupButton size="icon-sm" variant="ghost" className="size-9 rounded-full" aria-label="Hide the message box" onClick={onMinimize}>
                  <Minus />
                </InputGroupButton>
              )}
              {running ? (
                <InputGroupButton size="icon-sm" variant="outline" className="size-9 rounded-full" aria-label="Stop Claude" onClick={() => void onStop()}>
                  <Square />
                </InputGroupButton>
              ) : (
                <InputGroupButton type="submit" size="icon-sm" variant="default" className="size-9 rounded-full" aria-label="Send" disabled={!text.trim() || sending}>
                  <ArrowUp />
                </InputGroupButton>
              )}
            </InputGroupAddon>
          </InputGroup>
        ) : (
          <InputGroup className="bg-card">
            <InputGroupTextarea
              aria-label="Message to Claude"
              placeholder={running ? "Claude is working. You can stop it." : placeholder}
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit(text);
                }
              }}
              className="max-h-48"
            />
            <InputGroupAddon align="block-end" className="justify-end">
              {running ? (
                <InputGroupButton size="icon-sm" variant="outline" aria-label="Stop Claude" onClick={() => void onStop()}>
                  <Square />
                </InputGroupButton>
              ) : (
                <InputGroupButton type="submit" size="icon-sm" variant="default" aria-label="Send" disabled={!text.trim() || sending}>
                  <ArrowUp />
                </InputGroupButton>
              )}
            </InputGroupAddon>
          </InputGroup>
        )}
      </form>
    </div>
  );
}
