import type { VectorItem } from "@vector/shared";
import { ItemCard } from "@vector/ui/components/ItemCard.tsx";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { act, fetchItem, hasItem, useVectorView } from "./host.ts";
import { Status } from "./Status.tsx";
import "./styles.css";

type Data = { item: VectorItem };

function ItemView() {
  const { state, app, setData } = useVectorView<Data>({
    name: "item",
    accept: hasItem,
    refresh: async (a, data) => {
      const item = await fetchItem(a, data.item.id);
      return item ? { item } : null;
    },
  });

  if (state.phase !== "ready") return <Status state={state} />;

  const { item } = state.data;
  return (
    <div className="p-5">
      <ItemCard
        key={item.id}
        item={item}
        compact
        onAct={async (current, action, note) => {
          if (!app) throw new Error("Not connected to the host.");
          const next = await act(app, current, action.intent, note, (fresh) => setData({ item: fresh }));
          setData({ item: next });
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ItemView />
  </StrictMode>,
);
