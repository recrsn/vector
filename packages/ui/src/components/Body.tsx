import type { ItemLink } from "@vector/shared";
import { ExternalLink } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Markdown } from "./Markdown.tsx";
import { Button } from "./ui/button";
import { Collapsible, CollapsibleTrigger } from "./ui/collapsible";

/** An item's markdown context. Long text starts clamped, with a way to read all of it. */
export function Body({ source }: { source: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setOverflows(el.scrollHeight > el.clientHeight + 4);
  }, [source]);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-3 max-w-[68ch]">
      <div ref={ref} className={`relative ${open ? "" : "max-h-72 overflow-hidden"}`}>
        <Markdown source={source} />
        {overflows && !open && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[var(--card-bg,var(--background))] to-transparent" />
        )}
      </div>
      {overflows && (
        <CollapsibleTrigger render={<Button variant="link" size="sm" className="h-auto px-0 text-muted-foreground" />}>{open ? "Show less" : "Show all"}</CollapsibleTrigger>
      )}
    </Collapsible>
  );
}

/** An item's links on one line. */
export function Links({ links }: { links: ItemLink[] }) {
  if (links.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-x-1">
      {links.map((link) => (
        <Button
          key={`${link.label}-${link.url}`}
          variant="link"
          size="sm"
          className="h-auto px-0 pr-3"
          nativeButton={false}
          render={<a href={link.url} target="_blank" rel="noreferrer" />}
        >
          {link.label}
          <ExternalLink className="size-3" />
        </Button>
      ))}
    </div>
  );
}
