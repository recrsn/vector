import type { ItemKind, Scout, ScoutItemChange, ScoutTrigger, ScoutWebhookTarget, Severity } from "@vector/shared";
import { Alert, AlertDescription } from "@vector/ui/components/ui/alert";
import { Button } from "@vector/ui/components/ui/button";
import { Checkbox } from "@vector/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@vector/ui/components/ui/dialog";
import { Input } from "@vector/ui/components/ui/input";
import { Label } from "@vector/ui/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@vector/ui/components/ui/native-select";
import { Switch } from "@vector/ui/components/ui/switch";
import { Textarea } from "@vector/ui/components/ui/textarea";
import { Plus, Trash2 } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

const CHANGES: ScoutItemChange[] = ["created", "updated", "resolved"];
const KINDS: ItemKind[] = ["decision", "alert", "update"];
const SEVERITIES: Severity[] = ["P0", "P1", "P2", "info"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

interface Draft {
  name: string;
  title: string;
  description: string;
  instructions: string;
  model: string;
  effort: string;
  maxTurns: string;
  maxBudgetUsd: string;
  timeoutMinutes: string;
  cwd: string;
  mcpServers: string;
  triggers: ScoutTrigger[];
  webhooks: ScoutWebhookTarget[];
  enabled: boolean;
}

function draftFrom(scout: Scout | null): Draft {
  return {
    name: scout?.name ?? "",
    title: scout?.title ?? "",
    description: scout?.description ?? "",
    instructions: scout?.instructions ?? "",
    model: scout?.model ?? "claude-opus-5-5",
    effort: scout?.effort ?? "",
    maxTurns: String(scout?.maxTurns ?? 40),
    maxBudgetUsd: scout?.maxBudgetUsd ? String(scout.maxBudgetUsd) : "",
    timeoutMinutes: String(scout?.timeoutMinutes ?? 30),
    cwd: scout?.cwd ?? "",
    mcpServers: scout && Object.keys(scout.mcpServers).length ? JSON.stringify(scout.mcpServers, null, 2) : "",
    triggers: scout?.triggers ?? [],
    webhooks: scout?.webhooks ?? [],
    enabled: scout?.enabled ?? false,
  };
}

/** Turn the draft into the API body. Throws a message the person can act on. */
function toBody(d: Draft, editing: boolean): Record<string, unknown> {
  let mcpServers: unknown = {};
  if (d.mcpServers.trim()) {
    try {
      mcpServers = JSON.parse(d.mcpServers);
    } catch {
      throw new Error("MCP servers is not valid JSON.");
    }
  }
  const num = (v: string) => (v.trim() ? Number(v) : undefined);
  // An edit sends null to clear a field; a new scout leaves it out.
  const empty = editing ? null : undefined;
  const body: Record<string, unknown> = {
    title: d.title.trim(),
    description: d.description,
    instructions: d.instructions,
    model: d.model.trim(),
    effort: d.effort || empty,
    maxTurns: num(d.maxTurns),
    maxBudgetUsd: num(d.maxBudgetUsd) ?? empty,
    timeoutMinutes: num(d.timeoutMinutes),
    cwd: d.cwd.trim() || empty,
    mcpServers,
    triggers: d.triggers,
    webhooks: d.webhooks.map((w) => ({ ...w, secret: w.secret || undefined })),
    enabled: d.enabled,
  };
  if (!editing) body.name = d.name.trim();
  return body;
}

const list = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Toggle<T extends string>({
  values,
  selected,
  onChange,
}: {
  values: readonly T[];
  selected: T[] | undefined;
  onChange: (next: T[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {values.map((v) => (
        <label key={v} className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={selected?.includes(v) ?? false}
            onCheckedChange={(on) =>
              onChange(on ? [...(selected ?? []), v] : (selected ?? []).filter((s) => s !== v))
            }
          />
          {v}
        </label>
      ))}
    </div>
  );
}

function TriggerEditor({ trigger, onChange }: { trigger: ScoutTrigger; onChange: (t: ScoutTrigger) => void }) {
  if (trigger.kind === "interval") {
    return (
      <Field label="Every (minutes)">
        {(id) => (
          <Input
            id={id}
            type="number"
            min={1}
            value={trigger.everyMinutes}
            onChange={(e) => onChange({ ...trigger, everyMinutes: Number(e.target.value) })}
            className="w-32"
          />
        )}
      </Field>
    );
  }
  if (trigger.kind === "webhook") {
    return (
      <p className="text-sm text-muted-foreground">
        Runs on <code className="font-mono text-xs">POST /api/scouts/&lt;name&gt;/trigger</code> with the scout's
        token. The scout sees the request body.
      </p>
    );
  }
  return (
    <div className="grid gap-3">
      <Field label="When an item is">
        {() => <Toggle values={CHANGES} selected={trigger.changes} onChange={(changes) => onChange({ ...trigger, changes })} />}
      </Field>
      <Field label="Item kinds" hint="None checked: any kind.">
        {() => (
          <Toggle values={KINDS} selected={trigger.itemKinds} onChange={(itemKinds) => onChange({ ...trigger, itemKinds })} />
        )}
      </Field>
      <Field label="Severities" hint="None checked: any severity.">
        {() => (
          <Toggle
            values={SEVERITIES}
            selected={trigger.severities}
            onChange={(severities) => onChange({ ...trigger, severities })}
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Sources" hint="Comma-separated. Empty: any.">
          {(id) => (
            <Input
              id={id}
              defaultValue={trigger.sources?.join(", ") ?? ""}
              onBlur={(e) => onChange({ ...trigger, sources: list(e.target.value) })}
            />
          )}
        </Field>
        <Field label="Categories" hint="Comma-separated. Empty: any.">
          {(id) => (
            <Input
              id={id}
              defaultValue={trigger.categories?.join(", ") ?? ""}
              onBlur={(e) => onChange({ ...trigger, categories: list(e.target.value) })}
            />
          )}
        </Field>
      </div>
      <Field label="Cooldown (seconds)" hint="Matching changes in this time after a run starts are ignored.">
        {(id) => (
          <Input
            id={id}
            type="number"
            min={0}
            value={trigger.cooldownSeconds}
            onChange={(e) => onChange({ ...trigger, cooldownSeconds: Number(e.target.value) })}
            className="w-32"
          />
        )}
      </Field>
    </div>
  );
}

function newTrigger(kind: ScoutTrigger["kind"]): ScoutTrigger {
  if (kind === "interval") return { kind, everyMinutes: 60 };
  if (kind === "event") return { kind, changes: ["created"], cooldownSeconds: 60 };
  return { kind: "webhook" };
}

const TRIGGER_LABELS: Record<ScoutTrigger["kind"], string> = {
  interval: "On a schedule",
  event: "When a Vector item changes",
  webhook: "On an incoming webhook",
};

/** Create a scout, or edit one when `scout` is set. */
export function ScoutForm({
  open,
  scout,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  scout: Scout | null;
  onOpenChange: (open: boolean) => void;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftFrom(scout));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const editing = scout !== null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await onSave(toBody(draft, editing));
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${scout.title}` : "New scout"}</DialogTitle>
            <DialogDescription>
              A scout runs Claude Code with no tool limits, keeps a notebook and a state, and reports through alerts,
              decisions, updates, notifications and webhooks.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Title">
              {(id) => <Input id={id} required value={draft.title} onChange={(e) => set("title", e.target.value)} />}
            </Field>
            <Field label="Name" hint={editing ? "The name does not change." : "Lowercase letters, digits and -."}>
              {(id) => (
                <Input
                  id={id}
                  required
                  disabled={editing}
                  pattern="[a-z0-9][a-z0-9\-]{0,62}"
                  value={draft.name}
                  onChange={(e) => set("name", e.target.value)}
                  className="font-mono"
                />
              )}
            </Field>
          </div>
          <Field label="Description">
            {(id) => <Input id={id} value={draft.description} onChange={(e) => set("description", e.target.value)} />}
          </Field>
          <Field label="Instructions" hint="Markdown. What to watch, how to judge it, and when to report.">
            {(id) => (
              <Textarea
                id={id}
                required
                rows={8}
                value={draft.instructions}
                onChange={(e) => set("instructions", e.target.value)}
                className="font-mono text-xs"
              />
            )}
          </Field>

          <section className="grid gap-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">Triggers</h3>
              <NativeSelect
                size="sm"
                value=""
                aria-label="Add a trigger"
                onChange={(e) => {
                  if (e.target.value) set("triggers", [...draft.triggers, newTrigger(e.target.value as ScoutTrigger["kind"])]);
                }}
              >
                <NativeSelectOption value="">Add a trigger…</NativeSelectOption>
                {(Object.keys(TRIGGER_LABELS) as ScoutTrigger["kind"][]).map((k) => (
                  <NativeSelectOption key={k} value={k}>
                    {TRIGGER_LABELS[k]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {draft.triggers.length === 0 && (
              <p className="text-sm text-muted-foreground">No triggers. The scout runs only when you start it.</p>
            )}
            {draft.triggers.map((t, i) => (
              <div key={i} className="grid gap-3 rounded-2xl border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">{TRIGGER_LABELS[t.kind]}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Remove trigger"
                    onClick={() => set("triggers", draft.triggers.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </Button>
                </div>
                <TriggerEditor
                  trigger={t}
                  onChange={(next) => set("triggers", draft.triggers.map((x, j) => (j === i ? next : x)))}
                />
              </div>
            ))}
          </section>

          <section className="grid gap-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">Webhook targets</h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => set("webhooks", [...draft.webhooks, { name: "", url: "" }])}
              >
                <Plus />
                Add target
              </Button>
            </div>
            {draft.webhooks.map((w, i) => {
              const update = (patch: Partial<ScoutWebhookTarget>) =>
                set("webhooks", draft.webhooks.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <div key={i} className="grid grid-cols-[8rem_1fr_9rem_auto] items-center gap-2">
                  <Input aria-label="Name" placeholder="name" required value={w.name} onChange={(e) => update({ name: e.target.value })} />
                  <Input aria-label="URL" placeholder="https://…" type="url" required value={w.url} onChange={(e) => update({ url: e.target.value })} />
                  <Input
                    aria-label="Signing secret"
                    placeholder="secret (optional)"
                    value={w.secret ?? ""}
                    onChange={(e) => update({ secret: e.target.value })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Remove target"
                    onClick={() => set("webhooks", draft.webhooks.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </Button>
                </div>
              );
            })}
          </section>

          <section className="grid gap-4 sm:grid-cols-3">
            <Field label="Model">
              {(id) => <Input id={id} value={draft.model} onChange={(e) => set("model", e.target.value)} className="font-mono" />}
            </Field>
            <Field label="Effort">
              {(id) => (
                <NativeSelect id={id} value={draft.effort} onChange={(e) => set("effort", e.target.value)} className="w-full">
                  <NativeSelectOption value="">Model default</NativeSelectOption>
                  {EFFORTS.map((e) => (
                    <NativeSelectOption key={e} value={e}>
                      {e}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label="Max turns">
              {(id) => <Input id={id} type="number" min={1} value={draft.maxTurns} onChange={(e) => set("maxTurns", e.target.value)} />}
            </Field>
            <Field label="Budget per run (USD)" hint="Empty: no limit.">
              {(id) => (
                <Input id={id} type="number" min={0} step="0.01" value={draft.maxBudgetUsd} onChange={(e) => set("maxBudgetUsd", e.target.value)} />
              )}
            </Field>
            <Field label="Timeout (minutes)">
              {(id) => (
                <Input id={id} type="number" min={1} value={draft.timeoutMinutes} onChange={(e) => set("timeoutMinutes", e.target.value)} />
              )}
            </Field>
            <Field label="Working directory" hint="Empty: the scout's own folder.">
              {(id) => <Input id={id} value={draft.cwd} onChange={(e) => set("cwd", e.target.value)} className="font-mono" />}
            </Field>
          </section>
          <Field label="Extra MCP servers" hint='JSON in Claude Code format, such as {"github": {"type": "http", "url": "…"}}. Your user MCP servers load too.'>
            {(id) => (
              <Textarea
                id={id}
                rows={3}
                value={draft.mcpServers}
                onChange={(e) => set("mcpServers", e.target.value)}
                className="font-mono text-xs"
              />
            )}
          </Field>

          <label className="flex items-center gap-3 text-sm">
            <Switch checked={draft.enabled} onCheckedChange={(on) => set("enabled", on)} />
            On: triggers start runs
          </label>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : editing ? "Save" : "Create scout"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
