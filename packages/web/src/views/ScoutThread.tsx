import type { ScoutThread, ScoutThreadMessage } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Bubble, BubbleContent } from "@vector/ui/components/ui/bubble";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@vector/ui/components/ui/input-group";
import { Message, MessageContent } from "@vector/ui/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@vector/ui/components/ui/message-scroller";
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
import { ArrowUp, Square, Wrench } from "lucide-react";
import { useState } from "react";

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
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <Wrench />
            </TraceIcon>
            <TraceTitle>{lines.length === 1 ? lines[0]!.split(" ")[0] : `Used ${lines.length} tools`}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <ul className="mt-1.5 grid gap-1 border-l pl-3 font-mono text-xs text-muted-foreground">
            {lines.map((line, i) => (
              <li key={i} className="break-all">
                {line}
              </li>
            ))}
          </ul>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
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
  return (
    <Message>
      <MessageContent>
        <Bubble variant="ghost">
          <BubbleContent>
            <Markdown source={message.text} className="text-sm text-foreground" />
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  );
}

const STARTERS_NEW = [
  "Watch our GitHub releases and tell me when CI fails on main.",
  "Check disk and memory on my servers every hour.",
  "Triage new P0 and P1 alerts and suggest a first step.",
];
const STARTERS_EDIT = ["Tighten the thresholds.", "Do a test run and tell me what it found.", "Why did the last run fail?"];

/**
 * The setup thread: a chat with the authoring agent that designs the scout,
 * looks around for context, sets thresholds and saves the scout.
 */
export function ScoutThreadPanel({
  thread,
  editing,
  onSend,
  onStop,
}: {
  thread: ScoutThread | null;
  /** True when the scout exists, which changes the suggestions. */
  editing: boolean;
  onSend: (message: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const running = thread?.status === "running";
  const messages = thread?.messages ?? [];

  const submit = async (message: string) => {
    const trimmed = message.trim();
    if (!trimmed || running || sending) return;
    setSending(true);
    try {
      await onSend(trimmed);
      setText("");
    } finally {
      setSending(false);
    }
  };

  return (
    <section aria-label="Setup thread" className="flex h-full min-h-[28rem] flex-col overflow-hidden rounded-2xl border bg-card">
      <header className="flex items-center gap-2 border-b px-4 py-2.5">
        <h2 className="text-sm font-medium">Set up with Claude</h2>
        {thread && thread.costUsd > 0 && (
          <span className="ml-auto text-xs text-muted-foreground tabular-nums" title="Spent on this thread">
            ${thread.costUsd.toFixed(2)}
          </span>
        )}
      </header>

      {messages.length === 0 ? (
        <div className="flex flex-1 flex-col justify-end gap-3 p-4">
          <p className="text-sm text-muted-foreground">
            {editing
              ? "Ask Claude to refine this scout: thresholds, triggers, what to report. It can look around and run a test."
              : "Tell Claude what to watch. It asks questions, looks around your machine for context, sets thresholds and saves the scout."}
          </p>
          <div className="flex flex-wrap gap-2">
            {(editing ? STARTERS_EDIT : STARTERS_NEW).map((s) => (
              <button
                key={s}
                type="button"
                className="rounded-xl border px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => setText(s)}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <MessageScrollerProvider autoScroll>
          <MessageScroller className="flex-1">
            <MessageScrollerViewport>
              <MessageScrollerContent className="gap-4 p-4">
                {blocks(messages).map((b) => (
                  <MessageScrollerItem key={b.kind === "message" ? b.message.seq : `t${b.seq}`}>
                    {b.kind === "message" ? <ThreadMessage message={b.message} /> : <ToolRun lines={b.lines} />}
                  </MessageScrollerItem>
                ))}
                {running && (
                  <MessageScrollerItem>
                    <Trace>
                      <TraceLine status="running">
                        <TraceIcon>
                          <Spinner />
                        </TraceIcon>
                        <TraceTitle>Working…</TraceTitle>
                      </TraceLine>
                    </Trace>
                  </MessageScrollerItem>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>
      )}

      <form
        className="border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(text);
        }}
      >
        <InputGroup>
          <InputGroupTextarea
            aria-label="Message to Claude"
            placeholder={running ? "Claude is working…" : editing ? "What should change?" : "What should this scout watch?"}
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
              <InputGroupButton size="icon-sm" variant="outline" aria-label="Stop" onClick={() => void onStop()}>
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
    </section>
  );
}
