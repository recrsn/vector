import type { ScoutSetupContext } from "@vector/shared";
import { Button } from "@vector/ui/components/ui/button";
import { ArrowUp } from "lucide-react";
import { useRef, useState } from "react";
import { scoutIdeas } from "../lib/scout-ideas.ts";

/**
 * The opening of a new scout: one question, written as the headline you
 * type into, and ideas drawn from what this machine can reach.
 */
export function ScoutHero({
  context,
  onStart,
}: {
  context: ScoutSetupContext | null;
  onStart: (message: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [starting, setStarting] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const ideas = scoutIdeas(context);

  const start = async () => {
    const message = text.trim();
    if (!message || starting) return;
    setStarting(true);
    try {
      await onStart(message);
    } catch {
      setStarting(false);
    }
  };

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-14 pt-[8vh] pb-16">
      <form
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <label htmlFor="scout-goal" className="sr-only">
          What should a scout watch for you?
        </label>
        <textarea
          id="scout-goal"
          ref={field}
          autoFocus
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void start();
            }
          }}
          placeholder="What should a scout watch for you?"
          className="field-sizing-content min-h-[1lh] w-full resize-none bg-transparent font-heading text-3xl leading-tight font-semibold tracking-tight text-foreground outline-none placeholder:text-muted-foreground/55 sm:text-4xl"
        />
        <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-4">
          <p className="max-w-md text-sm text-muted-foreground">
            Say it the way you would to a colleague. Claude asks what it needs, looks around this machine, and builds the scout with you.
          </p>
          <Button type="submit" disabled={!text.trim() || starting}>
            {starting ? "Starting" : "Start"}
            <ArrowUp />
          </Button>
        </div>
      </form>

      <section aria-labelledby="ideas" className="grid gap-3">
        <h2 id="ideas" className="text-sm font-medium text-muted-foreground">
          {context?.tools.length || context?.sources.length ? "Ideas from what this machine can reach" : "Ideas"}
        </h2>
        <ul className="divide-y border-y">
          {ideas.map((idea) => (
            <li key={idea.prompt}>
              <button
                type="button"
                onClick={() => {
                  setText(idea.prompt);
                  field.current?.focus();
                }}
                className="grid w-full gap-0.5 py-3 text-left outline-none transition-colors hover:text-primary focus-visible:text-primary"
              >
                <span className="text-base">{idea.prompt}</span>
                {idea.basis && <span className="text-xs text-muted-foreground">Because {idea.basis}</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
