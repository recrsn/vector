import {
  Command as CommandRoot,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@vector/ui/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@vector/ui/components/ui/dialog";
import { Kbd, KbdGroup } from "@vector/ui/components/ui/kbd";

export interface Command {
  id: string;
  label: string;
  /** Items are listed after the actions. */
  group: "Actions" | "Items";
  run: () => void | Promise<void>;
}

export function CommandMenu({
  open,
  commands,
  onOpenChange,
}: {
  open: boolean;
  commands: Command[];
  onOpenChange: (open: boolean) => void;
}) {
  const groups = (["Actions", "Items"] as const)
    .map((name) => ({ name, list: commands.filter((c) => c.group === name) }))
    .filter((g) => g.list.length > 0);

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Commands"
      description="Find an item or go somewhere"
      showCloseButton={false}
    >
      <CommandRoot>
        <CommandInput placeholder="Find an item or go somewhere" />
        <CommandList>
          <CommandEmpty>Nothing matches. Try fewer words.</CommandEmpty>
          {groups.map((g) => (
            <CommandGroup key={g.name} heading={g.name}>
              {g.list.map((cmd) => (
                <CommandItem
                  key={cmd.id}
                  value={`${cmd.label} ${cmd.id}`}
                  onSelect={() => {
                    onOpenChange(false);
                    void cmd.run();
                  }}
                >
                  <span className="truncate">{cmd.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </CommandRoot>
    </CommandDialog>
  );
}

const SHORTCUTS: Array<[string[], string]> = [
  [["j", "k"], "Next or previous item"],
  [["1–9"], "Select an answer, then press Enter to send it"],
  [["n"], "Add a note"],
  [["⌘", "K"], "Find an item or go somewhere"],
  [["?"], "Show this list"],
];

export function ShortcutSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>No key sends an answer by itself. You always confirm with Enter.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[6rem_1fr] gap-y-2.5 text-sm">
          {SHORTCUTS.map(([keys, label]) => (
            <div key={label} className="contents">
              <dt>
                <KbdGroup>
                  {keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </KbdGroup>
              </dt>
              <dd className="text-ink-soft">{label}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
