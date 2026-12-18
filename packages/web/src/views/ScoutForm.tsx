import type { ItemKind, Scout, ScoutTrigger, ScoutWebhookTarget } from "@vector/shared";
import { Alert, AlertDescription } from "@vector/ui/components/ui/alert";
import { Button } from "@vector/ui/components/ui/button";
import { Checkbox } from "@vector/ui/components/ui/checkbox";
import { Input } from "@vector/ui/components/ui/input";
import { Label } from "@vector/ui/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@vector/ui/components/ui/native-select";
import { Switch } from "@vector/ui/components/ui/switch";
import { Textarea } from "@vector/ui/components/ui/textarea";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { triggerLabel } from "./Scouts.tsx";

const KINDS: ItemKind[] = ["alert", "decision", "update"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const UNITS = { minutes: 1, hours: 60, days: 1440 } as const;
type Unit = keyof typeof UNITS;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

type EventTrigger = Extract<ScoutTrigger, { kind: "event" }>;
/** One way to run. "keep" leaves a scout's several triggers as they are. */
type When = "manual" | "interval" | "event" | "webhook" | "keep";

interface Draft {
  title: string;
  name: string;
  nameTouched: boolean;
  instructions: string;
  when: When;
  every: string;
  unit: Unit;
  event: EventTrigger;
  enabled: boolean;
  description: string;
  model: string;
  effort: string;
  maxTurns: string;
  maxBudgetUsd: string;
  timeoutMinutes: string;
  cwd: string;
  mcpServers: string;
  webhooks: ScoutWebhookTarget[];
}

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);

function splitInterval(minutes: number): { every: string; unit: Unit } {
  if (minutes % 1440 === 0) return { every: String(minutes / 1440), unit: "days" };
  if (minutes % 60 === 0) return { every: String(minutes / 60), unit: "hours" };
  return { every: String(minutes), unit: "minutes" };
}

function draftFrom(scout: Scout | null): Draft {
  const triggers = scout?.triggers ?? [];
  const only = triggers.length === 1 ? triggers[0] : undefined;
  const when: When = !scout ? "interval" : triggers.length === 0 ? "manual" : only ? only.kind : "keep";
  const interval = only?.kind === "interval" ? splitInterval(only.everyMinutes) : { every: "1", unit: "hours" as Unit };
  return {
    title: scout?.title ?? "",
    name: scout?.name ?? "",
    nameTouched: scout !== null,
    instructions: scout?.instructions ?? "",
    when,
    ...interval,
    event: only?.kind === "event" ? only : { kind: "event", changes: ["created"], itemKinds: ["alert"], cooldownSeconds: 0 },
    enabled: scout?.enabled ?? true,
    description: scout?.description ?? "",
    model: scout?.model ?? "claude-opus-5-5",
    effort: scout?.effort ?? "",
    maxTurns: scout?.maxTurns != null ? String(scout.maxTurns) : "",
    maxBudgetUsd: scout?.maxBudgetUsd != null ? String(scout.maxBudgetUsd) : "",
    timeoutMinutes: scout?.timeoutMinutes != null ? String(scout.timeoutMinutes) : "",
    cwd: scout?.cwd ?? "",
    mcpServers: scout && Object.keys(scout.mcpServers).length ? JSON.stringify(scout.mcpServers, null, 2) : "",
    webhooks: scout?.webhooks ?? [],
  };
}

function triggersFrom(d: Draft): ScoutTrigger[] | undefined {
  switch (d.when) {
    case "keep":
      return undefined;
    case "manual":
      return [];
    case "interval":
      return [{ kind: "interval", everyMinutes: Math.max(1, Math.round(Number(d.every) * UNITS[d.unit])) }];
    case "event":
      return [d.event];
    case "webhook":
      return [{ kind: "webhook" }];
  }
}

/** Turn the draft into the API body. Throws a message the person can act on. */
function toBody(d: Draft, editing: boolean): Record<string, unknown> {
  if (!editing && !NAME_PATTERN.test(d.name.trim())) {
    throw new Error("Set an ID under More options: lowercase letters, digits and -.");
  }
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
    maxTurns: num(d.maxTurns) ?? empty,
    maxBudgetUsd: num(d.maxBudgetUsd) ?? empty,
    timeoutMinutes: num(d.timeoutMinutes) ?? empty,
    cwd: d.cwd.trim() || empty,
    mcpServers,
    triggers: triggersFrom(d),
    webhooks: d.webhooks.map((w) => ({ ...w, secret: w.secret || undefined })),
    enabled: d.enabled,
  };
  if (!editing) body.name = d.name.trim();
  return body;
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** The form on the new and edit scout pages. Edits `scout` when it is set. */
export function ScoutForm({
  scout,
  onCancel,
  onSave,
}: {
  scout: Scout | null;
  onCancel: () => void;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  // `base` is the saved scout as the form last loaded it; edits diverge from it.
  const [base, setBase] = useState<Draft>(() => draftFrom(scout));
  const [draft, setDraft] = useState<Draft>(base);
  const [loadedAt, setLoadedAt] = useState(scout?.updatedAt);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const load = () => {
    const next = draftFrom(scout);
    setBase(next);
    setDraft(next);
    setLoadedAt(scout?.updatedAt);
  };
  // Someone else saved the scout, such as the setup agent. Take their
  // version unless the person has unsaved edits.
  const changedElsewhere = scout !== null && scout.updatedAt !== loadedAt;
  useEffect(() => {
    if (changedElsewhere && !dirty) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changedElsewhere, dirty]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const editing = scout !== null;

  const setTitle = (title: string) => setDraft((d) => ({ ...d, title, name: d.nameTouched ? d.name : slug(title) }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await onSave(toBody(draft, editing));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
        <form onSubmit={submit} className="grid max-w-2xl gap-5">
          {changedElsewhere && dirty && (
            <Alert>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                The scout changed while you edited it.
                <Button type="button" size="xs" variant="outline" onClick={load}>
                  Load the saved version
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <Field label="Name">
            {(id) => (
              <Input id={id} required autoFocus placeholder="Release watch" value={draft.title} onChange={(e) => setTitle(e.target.value)} />
            )}
          </Field>

          <Field label="What should it do?" hint="Say what to watch, what counts as a problem, and when to tell you.">
            {(id) => (
              <Textarea
                id={id}
                required
                rows={6}
                placeholder="Check the latest vector release on GitHub. Raise an alert if CI fails on main."
                value={draft.instructions}
                onChange={(e) => set("instructions", e.target.value)}
              />
            )}
          </Field>

          <div className="grid gap-3">
            <Field label="When should it run?">
              {(id) => (
                <NativeSelect id={id} value={draft.when} onChange={(e) => set("when", e.target.value as When)} className="w-full">
                  {draft.when === "keep" && scout && (
                    <NativeSelectOption value="keep">Keep: {scout.triggers.map(triggerLabel).join(", ")}</NativeSelectOption>
                  )}
                  <NativeSelectOption value="interval">On a schedule</NativeSelectOption>
                  <NativeSelectOption value="event">When something arrives in Vector</NativeSelectOption>
                  <NativeSelectOption value="webhook">When a webhook calls it</NativeSelectOption>
                  <NativeSelectOption value="manual">Only when I start it</NativeSelectOption>
                </NativeSelect>
              )}
            </Field>
            {draft.when === "interval" && (
              <div className="flex items-center gap-2 text-sm">
                Every
                <Input
                  aria-label="Interval"
                  type="number"
                  min={1}
                  required
                  value={draft.every}
                  onChange={(e) => set("every", e.target.value)}
                  className="w-20"
                />
                <NativeSelect aria-label="Unit" value={draft.unit} onChange={(e) => set("unit", e.target.value as Unit)}>
                  {(Object.keys(UNITS) as Unit[]).map((u) => (
                    <NativeSelectOption key={u} value={u}>
                      {u}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
            {draft.when === "event" && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                <span className="text-muted-foreground">New</span>
                {KINDS.map((k) => (
                  <label key={k} className="flex items-center gap-2">
                    <Checkbox
                      checked={draft.event.itemKinds?.includes(k) ?? false}
                      onCheckedChange={(on) => {
                        const kinds = draft.event.itemKinds ?? [];
                        set("event", { ...draft.event, itemKinds: on ? [...kinds, k] : kinds.filter((x) => x !== k) });
                      }}
                    />
                    {k}s
                  </label>
                ))}
              </div>
            )}
            {draft.when === "webhook" && (
              <p className="text-xs text-muted-foreground">The URL and token show on the scout's Settings tab after you save.</p>
            )}
          </div>

          <details className="group rounded-2xl border px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium">
              <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
              More options
            </summary>
            <div className="mt-4 grid gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="ID" hint={editing ? "The ID does not change." : "Made from the name. Lowercase letters, digits and -."}>
                  {(id) => (
                    <Input
                      id={id}
                      disabled={editing}
                      value={draft.name}
                      onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value, nameTouched: true }))}
                      className="font-mono"
                    />
                  )}
                </Field>
                <Field label="Description">
                  {(id) => <Input id={id} value={draft.description} onChange={(e) => set("description", e.target.value)} />}
                </Field>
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
                <Field label="Budget per run (USD)" hint="Empty: no limit.">
                  {(id) => (
                    <Input id={id} type="number" min={0} step="0.01" value={draft.maxBudgetUsd} onChange={(e) => set("maxBudgetUsd", e.target.value)} />
                  )}
                </Field>
                <Field label="Timeout (minutes)" hint="Empty: no limit.">
                  {(id) => (
                    <Input id={id} type="number" min={1} value={draft.timeoutMinutes} onChange={(e) => set("timeoutMinutes", e.target.value)} />
                  )}
                </Field>
                <Field label="Max turns" hint="Empty: no limit.">
                  {(id) => <Input id={id} type="number" min={1} value={draft.maxTurns} onChange={(e) => set("maxTurns", e.target.value)} />}
                </Field>
                <Field label="Working directory" hint="Empty: the scout's own folder.">
                  {(id) => <Input id={id} value={draft.cwd} onChange={(e) => set("cwd", e.target.value)} className="font-mono" />}
                </Field>
              </div>

              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <Label>Webhook targets</Label>
                  <Button type="button" variant="ghost" size="xs" onClick={() => set("webhooks", [...draft.webhooks, { name: "", url: "" }])}>
                    <Plus />
                    Add
                  </Button>
                </div>
                {draft.webhooks.length === 0 && <p className="text-xs text-muted-foreground">URLs the scout can POST to.</p>}
                {draft.webhooks.map((w, i) => {
                  const update = (patch: Partial<ScoutWebhookTarget>) =>
                    set("webhooks", draft.webhooks.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                  return (
                    <div key={i} className="grid grid-cols-[7rem_1fr_7rem_auto] items-center gap-2">
                      <Input aria-label="Name" placeholder="name" required value={w.name} onChange={(e) => update({ name: e.target.value })} />
                      <Input aria-label="URL" placeholder="https://…" type="url" required value={w.url} onChange={(e) => update({ url: e.target.value })} />
                      <Input aria-label="Signing secret" placeholder="secret" value={w.secret ?? ""} onChange={(e) => update({ secret: e.target.value })} />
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
              </div>

              <Field label="Extra MCP servers" hint="JSON in Claude Code format. Your user MCP servers load too.">
                {(id) => (
                  <Textarea id={id} rows={3} value={draft.mcpServers} onChange={(e) => set("mcpServers", e.target.value)} className="font-mono text-xs" />
                )}
              </Field>
            </div>
          </details>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={draft.enabled} onCheckedChange={(on) => set("enabled", on)} />
              {draft.enabled ? "On" : "Off"}
            </label>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onCancel}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Saving…" : editing ? "Save" : "Create scout"}
              </Button>
            </div>
          </div>
        </form>
  );
}
