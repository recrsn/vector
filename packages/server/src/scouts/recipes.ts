import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type Scout,
  type ScoutCheckInput,
  type ScoutSignal,
  type ScriptResult,
  ScriptResultSchema,
  recipeText,
} from "@vector/shared";

type ScriptRecipe = Extract<NonNullable<ScoutSignal["recipe"]>, { kind: "script" }>;

/** How long one script may run. */
export const SCRIPT_TIMEOUT_MS = 120_000;
/** Scripts that run at once in one scout run. */
const SCRIPT_CONCURRENCY = 4;
const MAX_OUTPUT = 1_000_000;

/** The scout's working directory, where its recipes/ scripts live. */
export function scoutWorkDir(workDir: string, scout: Pick<Scout, "cwd" | "name">): string {
  return scout.cwd ?? join(workDir, scout.name);
}

export interface ScriptRun {
  command: string;
  /** The JSON lines it printed. */
  lines: ScriptResult[];
  /** Why it gave no result, when it did not. */
  error: string | null;
}

function tail(text: string, max = 600): string {
  const t = text.trim();
  return t.length > max ? `…${t.slice(-max)}` : t;
}

/**
 * Run one script recipe with bash in the scout's working directory and read
 * its JSON lines. Never throws: a missing file, a timeout or output with no
 * JSON line comes back as an error.
 */
export async function runScript(
  cwd: string,
  recipe: ScriptRecipe,
  env: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = SCRIPT_TIMEOUT_MS,
): Promise<ScriptRun> {
  const command = recipeText(recipe);
  if (!existsSync(join(cwd, recipe.script))) {
    return { command, lines: [], error: `${recipe.script} does not exist in ${cwd}.` };
  }
  if (signal?.aborted) return { command, lines: [], error: "The run was stopped." };
  const proc = Bun.spawn(["bash", recipe.script, ...recipe.args], {
    cwd,
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let killed: string | null = null;
  const kill = (why: string) => {
    killed ??= why;
    proc.kill();
  };
  const timer = setTimeout(() => kill(`Timed out after ${Math.round(timeoutMs / 1000)} s.`), timeoutMs);
  const onAbort = () => kill("The run was stopped.");
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (killed) return { command, lines: [], error: killed };
    const lines: ScriptResult[] = [];
    const bad: string[] = [];
    for (const raw of stdout.slice(0, MAX_OUTPUT).split("\n")) {
      const line = raw.trim();
      if (!line.startsWith("{")) continue;
      try {
        const parsed = ScriptResultSchema.safeParse(JSON.parse(line));
        if (parsed.success) lines.push(parsed.data);
        else bad.push(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      } catch {
        bad.push(`not JSON: ${line.slice(0, 120)}`);
      }
    }
    if (lines.length) return { command, lines, error: null };
    const why = bad.length ? `It printed lines that are not results (${bad[0]}).` : "It printed no JSON line.";
    return { command, lines, error: `Exit ${code}. ${why}${stderr.trim() ? ` stderr: ${tail(stderr)}` : ""}` };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** The line for one signal: the one with its key, or the only line. */
export function lineFor(run: ScriptRun, key: string): ScriptResult | null {
  return run.lines.find((l) => l.key === key) ?? (run.lines.length === 1 && !run.lines[0]!.key ? run.lines[0]! : null);
}

/** A script's line as a check. Without a status, a number at or below the limit is ok. */
export function lineCheck(signal: ScoutSignal, line: ScriptResult): ScoutCheckInput {
  let status = line.status;
  let note = line.note;
  if (!status) {
    if (line.number !== undefined && signal.limit !== null) status = line.number <= signal.limit ? "ok" : "breach";
    else {
      status = "unknown";
      note = `The script gave no status, and the signal has no number and limit to judge it.${note ? ` ${note}` : ""}`;
    }
  }
  if (line.escalate) note = `${note ? `${note} ` : ""}Asks for the analyst: ${line.escalate}`;
  return {
    signalId: signal.id,
    status,
    ...(line.value !== undefined ? { value: line.value } : {}),
    ...(line.number !== undefined ? { number: line.number } : {}),
    ...(note ? { note } : {}),
  };
}

export interface ScriptChecks {
  checks: ScoutCheckInput[];
  /** Reasons for an analyst run that scripts gave. */
  escalations: string[];
  /** One line per signal, for the log and a run summary. */
  lines: string[];
}

/**
 * Check every signal that has a script recipe. Signals that share one
 * command run it once.
 */
export async function checkScriptSignals(
  cwd: string,
  signals: ScoutSignal[],
  env: Record<string, string>,
  signal?: AbortSignal,
): Promise<ScriptChecks> {
  const groups = new Map<string, { recipe: ScriptRecipe; signals: ScoutSignal[] }>();
  for (const s of signals) {
    if (s.recipe?.kind !== "script") continue;
    const id = JSON.stringify([s.recipe.script, s.recipe.args]);
    const group = groups.get(id) ?? { recipe: s.recipe, signals: [] };
    group.signals.push(s);
    groups.set(id, group);
  }
  const queue = [...groups.values()];
  const results: { group: (typeof queue)[number]; run: ScriptRun }[] = [];
  const worker = async () => {
    for (let group = queue.shift(); group; group = queue.shift()) {
      results.push({ group, run: await runScript(cwd, group.recipe, env, signal) });
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCRIPT_CONCURRENCY, queue.length) }, worker));

  const out: ScriptChecks = { checks: [], escalations: [], lines: [] };
  for (const { group, run } of results) {
    for (const s of group.signals) {
      const line = run.error ? null : lineFor(run, s.key);
      const check: ScoutCheckInput = line
        ? lineCheck(s, line)
        : {
            signalId: s.id,
            status: "unknown",
            note: `The recipe failed: ${run.error ?? `${run.command} printed no line with key ${s.key}.`}`,
          };
      if (line?.escalate) out.escalations.push(`${s.name}: ${line.escalate}`);
      out.checks.push(check);
      out.lines.push(`${s.name}: ${check.status}${check.value ? ` (${check.value})` : ""}${check.status === "unknown" && check.note ? `. ${check.note}` : ""}`);
    }
  }
  return out;
}
