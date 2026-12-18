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
import { clockTime } from "@vector/ui/lib/format.ts";
import { cn } from "cn";
import { ArrowUp, Check, CircleAlert, CircleCheck, Square, Wrench } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { fetchScoutRun } from "../api.ts";
import { useApp } from "../app-context.ts";
import { useThreadStream } from "../lib/thread-stream.ts";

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

/** A run log line such as `Bash {"command":"df -k"}` in plain words. */
function runLogLine(type: string, text: string): string {
  if (type !== "tool") return text;
  const space = text.indexOf(" ");
  const name = space === -1 ? text : text.slice(0, space);
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(text.slice(space + 1)) as Record<string, unknown>;
  } catch {
    // Clipped or not JSON: show the name alone.
  }
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  if (name === "Bash") return str("description") || `Ran ${str("command")}`;
  if (name === "Read") return `Read ${str("file_path")}`;
  if (name === "WebFetch") return `Opened ${str("url")}`;
  return name.replaceAll("_", " ");
}

/** A test run the agent started, live until it finishes. */
function RunCard({ scoutName, runId }: { scoutName: string | null; runId: string }) {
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
  const recent = run?.log.filter((e) => e.type !== "system").slice(-4) ?? [];
  return (
    <div className="grid gap-3 rounded-2xl border p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        {!done ? <Spinner className="text-primary" /> : ok ? <CircleCheck className="size-4 text-primary" /> : <CircleAlert className="size-4 text-destructive" />}
        {!run ? "Test run" : !done ? "Test run in progress" : ok ? "Test run finished" : `Test run ${run.status}`}
        {run?.costUsd != null && <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">${run.costUsd.toFixed(2)}</span>}
      </div>
      {!done && recent.length > 0 && (
        <ol className="grid gap-1 text-xs text-muted-foreground">
          {recent.map((e, i) => (
            <li key={i} className="grid grid-cols-[3.5rem_1fr] gap-2">
              <span className="tabular-nums">{clockTime(e.at)}</span>
              <span className="line-clamp-2 break-words">{runLogLine(e.type, e.text)}</span>
            </li>
          ))}
        </ol>
      )}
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
  inline = false,
  since = 0,
  onSend,
  onStop,
}: {
  /** Null until the first message starts a thread. */
  thread: ScoutThread | null;
  placeholder: string;
  /** Shown before the first message. */
  empty?: ReactNode;
  /** Docked above the message box, such as the scout's summary. */
  dock?: ReactNode;
  /** Inside another page: the box sits under the messages and the page does not follow new content. */
  inline?: boolean;
  /** Show only messages after this seq, such as those sent since the page opened. */
  since?: number;
  onSend: (message: string) => Promise<void>;
  onStop: () => Promise<void>;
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

  // Follow new content, unless the person has scrolled up to read.
  const listRef = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    if (inline) return;
    const onScroll = () => {
      atBottom.current = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [inline]);
  useLayoutEffect(() => {
    if (!inline && atBottom.current) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [messages.length, live.text, live.tool, running]);

  // A question counts as answered once the person writes after it.
  const answerAfter = (seq: number) => messages.find((m) => m.seq > seq && m.role === "person")?.text ?? null;

  return (
    <div className={cn("flex flex-col", !inline && "min-h-[60dvh]")}>
            <ol ref={listRef} className={cn("grid flex-1 content-start gap-5", inline ? (list.length || running ? "pb-4" : "hidden") : "pt-2 pb-6")}>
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
                    <RunCard scoutName={thread?.scoutName ?? null} runId={b.message.data.runId} />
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

      <form
        className={cn("grid gap-2", !inline && "sticky bottom-0 bg-gradient-to-t from-background from-85% to-transparent pt-6 pb-4")}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(text);
        }}
      >
        {dock}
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
          <InputGroupAddon align="block-end" className="justify-between">
            <span className="text-xs text-muted-foreground tabular-nums">
              {thread && thread.costUsd > 0 ? `$${thread.costUsd.toFixed(2)} so far` : ""}
            </span>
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
      </form>
    </div>
  );
}
