import type { VectorItem } from "@vector/shared";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ItemCard } from "../components/ItemCard.tsx";
import { actInHost, extractStructuredPayload, McpAppBridge } from "./bridge.ts";

const bridge = new McpAppBridge();

function DecisionWidget() {
  const [item, setItem] = useState<VectorItem | null>(null);

  useEffect(() => {
    void bridge.initialize();
    return bridge.onNotification((method, params) => {
      if (method === "ui/notifications/tool-result" || method === "ui/notifications/tool-input") {
        const parsed = extractStructuredPayload<{ item?: VectorItem }>(params);
        if (parsed?.item) setItem(parsed.item);
      }
    });
  }, []);

  if (!item) {
    return <p className="p-5 text-sm text-muted">Loading the request…</p>;
  }

  return (
    <div className="p-5">
      <ItemCard
        key={item.id}
        item={item}
        compact
        onAct={async (current, action, note) => {
          setItem(await actInHost(bridge, current, action.intent, note));
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DecisionWidget />
  </StrictMode>,
);
