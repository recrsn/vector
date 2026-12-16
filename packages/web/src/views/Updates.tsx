import type { VectorItem } from "@vector/shared";
import { useState } from "react";
import { Body, Links } from "@vector/ui/components/Body.tsx";
import { Alert, AlertDescription } from "@vector/ui/components/ui/alert";
import { Button } from "@vector/ui/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@vector/ui/components/ui/collapsible";
import { Empty, EmptyHeader, EmptyTitle } from "@vector/ui/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@vector/ui/components/ui/item";
import { AlertCircle } from "lucide-react";
import type { ItemAction } from "@vector/ui/lib/actions.ts";
import { actionsFor } from "@vector/ui/lib/actions.ts";
import { timeAgo } from "@vector/ui/lib/format.ts";

interface UpdatesProps {
  updates: VectorItem[];
  openId: string | null;
  onToggle: (id: string | null) => void;
  onAct: (item: VectorItem, action: ItemAction) => Promise<void>;
}

function UpdateRow({
  item,
  open,
  onToggle,
  onAct,
}: {
  item: VectorItem;
  open: boolean;
  onToggle: () => void;
  onAct: (item: VectorItem, action: ItemAction) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const archived = item.status === "archived";

  return (
    <Collapsible open={open} onOpenChange={onToggle} role="listitem">
      <CollapsibleTrigger asChild>
        <Item asChild size="sm" className="w-full rounded-md px-2 text-left hover:bg-card/60">
          <button type="button">
            <ItemContent className="min-w-0 gap-0.5">
              <ItemTitle className={archived ? "text-muted-foreground" : undefined}>{item.title}</ItemTitle>
              {!open && <ItemDescription className="line-clamp-1">{item.summary}</ItemDescription>}
            </ItemContent>
            <ItemActions className="self-start text-xs text-muted-foreground tabular-nums" title={item.updatedAt}>
              {timeAgo(item.updatedAt)}
            </ItemActions>
          </button>
        </Item>
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className="settle px-2 pb-4">
          <p className="max-w-[62ch] text-ink-soft">{item.summary}</p>
          {item.source && <p className="mt-2 text-sm text-muted-foreground">From {item.source}.</p>}
          {item.bodyMd && <Body source={item.bodyMd} />}
          <Links links={item.links} />
          <div className="mt-4 flex flex-wrap gap-2">
            {actionsFor(item).map((action) => (
              <Button
                key={action.id}
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    await onAct(item, action);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "The action was not saved.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {action.label}
              </Button>
            ))}
          </div>
          {error && (
            <Alert variant="destructive" className="mt-3">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function Updates({ updates, openId, onToggle, onAct }: UpdatesProps) {
  const [showArchived, setShowArchived] = useState(false);
  const open = updates.filter((u) => u.status === "open");
  const archived = updates.filter((u) => u.status !== "open");
  const shown = showArchived ? [...open, ...archived] : open;

  return (
    <div className="settle">
      <h1 className="font-display text-xl leading-tight font-semibold tracking-tight">Updates</h1>
      <p className="mt-2 text-ink-soft">Progress your agents shared. Nothing here needs an answer.</p>

      {shown.length === 0 ? (
        <Empty className="mt-6 border">
          <EmptyHeader>
            <EmptyTitle>No new updates.</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup className="mt-5">
          {shown.map((item) => (
            <UpdateRow
              key={item.id}
              item={item}
              open={openId === item.id}
              onToggle={() => onToggle(openId === item.id ? null : item.id)}
              onAct={onAct}
            />
          )).flatMap((row, i) => (i > 0 ? [<ItemSeparator key={`sep-${i}`} />, row] : [row]))}
        </ItemGroup>
      )}

      {archived.length > 0 && (
        <Button
          variant="link"
          size="sm"
          onClick={() => setShowArchived((v) => !v)}
          className="mt-4 h-auto px-0 text-muted-foreground"
        >
          {showArchived ? "Hide archived" : `Show archived (${archived.length})`}
        </Button>
      )}
    </div>
  );
}
