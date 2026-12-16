import { type ReactNode, useEffect, useState } from "react";

function Sheet({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink/20 px-4 pt-[14vh]"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="settle w-full max-w-md overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_24px_60px_-20px_rgb(0_0_0/0.35)]"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export interface Command {
  id: string;
  label: string;
  run: () => void | Promise<void>;
}

export function CommandMenu({
  commands,
  onClose,
}: {
  commands: Command[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const q = query.trim().toLowerCase();
  const filtered = q ? commands.filter((c) => c.label.toLowerCase().includes(q)) : commands;

  const execute = (cmd: Command | undefined) => {
    if (!cmd) return;
    onClose();
    void cmd.run();
  };

  return (
    <Sheet label="Commands" onClose={onClose}>
      <input
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setIndex((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setIndex((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            execute(filtered[index]);
          }
        }}
        placeholder="Find an item or go somewhere"
        aria-label="Find an item or go somewhere"
        className="w-full border-b border-line bg-transparent px-5 py-4 text-ink placeholder:text-muted focus:outline-none"
      />
      <ul className="max-h-80 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <li className="px-3 py-6 text-center text-sm text-muted">
            Nothing matches. Try fewer words.
          </li>
        ) : (
          filtered.map((cmd, i) => (
            <li key={cmd.id}>
              <button
                type="button"
                onMouseEnter={() => setIndex(i)}
                onClick={() => execute(cmd)}
                className={`w-full truncate rounded-lg px-3 py-2 text-left ${
                  i === index ? "bg-canvas text-ink" : "text-ink-soft"
                }`}
              >
                {cmd.label}
              </button>
            </li>
          ))
        )}
      </ul>
    </Sheet>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ["j  k", "Next or previous item"],
  ["1 – 9", "Select an answer, then press Enter to send it"],
  ["n", "Add a note"],
  ["c", "Show more context"],
  ["⌘ K", "Find an item or go somewhere"],
  ["?", "Show this list"],
];

export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <Sheet label="Keyboard shortcuts" onClose={onClose}>
      <div className="p-6">
        <h2 className="font-display text-lg font-semibold">Keyboard shortcuts</h2>
        <p className="mt-1 text-sm text-muted">
          No key sends an answer by itself. You always confirm with Enter.
        </p>
        <dl className="mt-5 grid grid-cols-[6rem_1fr] gap-y-3">
          {SHORTCUTS.map(([keys, label]) => (
            <div key={keys} className="contents">
              <dt>
                <span className="kbd">{keys}</span>
              </dt>
              <dd className="text-ink-soft">{label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Sheet>
  );
}
