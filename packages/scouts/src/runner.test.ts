import { describe, expect, test } from "bun:test";
import type { Scout, ScoutLogEntry, ScoutRun, ScoutRunMemory, ScoutSignal } from "@vector/shared";
import type { QueryFn, ScoutHost } from "./host.ts";
import { checkerRunPrompt, resolveTimes, scoutRunPrompt, scoutSystemPrompt } from "./prompt.ts";
import { runScout } from "./runner.ts";
import { editOnce, mergeState } from "./tools.ts";

const scout: Scout = {
  id: "sct_1",
  name: "watch",
  title: "Watch",
  description: "",
  instructions: "Watch the API.",
  model: "claude-opus-5-5",
  checkerModel: null,
  effort: null,
  maxTurns: 10,
  maxBudgetUsd: null,
  timeoutMinutes: 5,
  cwd: null,
  mcpServers: {},
  triggers: [],
  webhooks: [{ name: "ops", url: "https://example.com/hook" }],
  enabled: true,
  status: "running",
  state: { cursor: 7 },
  notebookMd: "## Picture\n\nQuiet.",
  notebookRevision: 3,
  webhookToken: "t",
  lastRunId: null,
  lastRunStatus: null,
  lastRunAt: null,
  lastRunSummary: null,
  alerts: { firing: 0, acknowledged: 0, severity: null, title: null },
  nextRunAt: null,
  openWatches: 0,
  nextWakeAt: null,
  createdAt: "",
  updatedAt: "",
};

const run: ScoutRun = {
  id: "run_1",
  scoutId: "sct_1",
  trigger: { kind: "manual", detail: { by: "test" } },
  status: "running",
  tier: null,
  model: null,
  queuedAt: "",
  startedAt: "",
  finishedAt: null,
  numTurns: null,
  costUsd: null,
  resultText: null,
  error: null,
  outputs: { itemIds: [], webhooksSent: 0, notebookRevisions: [] },
};

function fakeHost(log: Omit<ScoutLogEntry, "at">[]): ScoutHost {
  const nope = async () => {
    throw new Error("not used");
  };
  return {
    readNotebook: nope,
    escalate: nope,
    logEvent: nope,
    reviseInstructions: nope,
    writeNotebook: nope,
    getState: nope,
    setState: nope,
    recordAlert: nope,
    recordUpdate: nope,
    recordDecision: nope,
    waitForDecision: nope,
    listItems: nope,
    getItem: nope,
    notify: nope,
    sendWebhook: nope,
    recordChecks: nope,
    listWatches: nope,
    getWatch: nope,
    openWatch: nope,
    addSignal: nope,
    retireSignal: nope,
    closeWatch: nope,
    remember: nope,
    forget: nope,
    recall: nope,
    log: (e) => log.push(e),
  };
}

/** A query that replays fixed messages and records its arguments. */
function fakeQuery(messages: unknown[], seen: { prompt?: unknown; options?: Record<string, unknown> }): QueryFn {
  return ((params: { prompt: unknown; options: Record<string, unknown> }) => {
    seen.prompt = params.prompt;
    seen.options = params.options;
    return (async function* () {
      for (const m of messages) yield m;
    })();
  }) as unknown as QueryFn;
}

describe("runScout", () => {
  test("maps a success result and logs text and tool calls", async () => {
    const log: Omit<ScoutLogEntry, "at">[] = [];
    const seen: { prompt?: unknown; options?: Record<string, unknown> } = {};
    const query = fakeQuery(
      [
        { type: "system", subtype: "init", claude_code_version: "2.1", model: "claude-opus-5-5", cwd: "/w" },
        {
          type: "assistant",
          parent_tool_use_id: null,
          message: {
            content: [
              { type: "text", text: "Checking the API." },
              { type: "tool_use", name: "mcp__vector__record_alert", input: { title: "Down" } },
            ],
          },
        },
        { type: "result", subtype: "success", is_error: false, num_turns: 4, total_cost_usd: 0.12, result: "One alert." },
      ],
      seen,
    );
    const outcome = await runScout({
      scout,
      run,
      previousRun: null,
      tier: "analyst",
      memory: { watches: [], standing: [], memories: [], alerts: [], closedAlerts: [], events: [] },
      host: fakeHost(log),
      query,
      claudePath: "/bin/claude",
      cwd: "/w",
      signal: new AbortController().signal,
    });
    expect(outcome).toEqual({ status: "succeeded", numTurns: 4, costUsd: 0.12, resultText: "One alert.", error: null });
    expect(log.map((l) => l.text)).toEqual([
      "Claude Code 2.1, model claude-opus-5-5, cwd /w",
      "Checking the API.",
      'record_alert {"title":"Down"}',
    ]);
    expect(seen.options).toMatchObject({
      model: "claude-opus-5-5",
      maxTurns: 10,
      pathToClaudeCodeExecutable: "/bin/claude",
      permissionMode: "bypassPermissions",
      cwd: "/w",
    });
    expect(String(seen.prompt)).toContain("Quiet.");
    expect(String(seen.prompt)).toContain('"cursor": 7');
  });

  test("maps an error result to a failed outcome", async () => {
    const outcome = await runScout({
      scout,
      run,
      previousRun: null,
      tier: "analyst",
      memory: { watches: [], standing: [], memories: [], alerts: [], closedAlerts: [], events: [] },
      host: fakeHost([]),
      query: fakeQuery(
        [{ type: "result", subtype: "error_max_turns", is_error: true, num_turns: 10, total_cost_usd: 1, errors: [] }],
        {},
      ),
      claudePath: "/bin/claude",
      cwd: "/w",
      signal: new AbortController().signal,
    });
    expect(outcome.status).toBe("failed");
    expect(outcome.error).toBe("error max turns");
  });

  test("a thrown error becomes a failed outcome", async () => {
    const query = (() => {
      throw new Error("spawn failed");
    }) as unknown as QueryFn;
    const outcome = await runScout({
      scout,
      run,
      previousRun: null,
      tier: "analyst",
      memory: { watches: [], standing: [], memories: [], alerts: [], closedAlerts: [], events: [] },
      host: fakeHost([]),
      query,
      claudePath: "/bin/claude",
      cwd: "/w",
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ status: "failed", error: "spawn failed" });
  });

  test("a checker run uses the checker model, prompt and tools", async () => {
    const seen: { prompt?: unknown; options?: Record<string, unknown> } = {};
    const outcome = await runScout({
      scout: { ...scout, checkerModel: "claude-haiku-5-5" },
      run: { ...run, trigger: { kind: "interval", detail: {} } },
      previousRun: null,
      tier: "checker",
      memory: { watches: [], standing: [], memories: [], alerts: [], closedAlerts: [], events: [] },
      host: fakeHost([]),
      query: fakeQuery([{ type: "result", subtype: "success", is_error: false, num_turns: 2, total_cost_usd: 0.01, result: "ok" }], seen),
      claudePath: "/bin/claude",
      cwd: "/w",
      signal: new AbortController().signal,
    });
    expect(outcome.status).toBe("succeeded");
    expect(seen.options?.model).toBe("claude-haiku-5-5");
    expect(String(seen.prompt)).toStartWith("Checker run run_1");
    // The notebook stays out of a checker run.
    expect(String(seen.prompt)).not.toContain("Quiet.");
    expect((seen.options?.systemPrompt as { append: string }).append).toContain("You are the checker");
  });

  test("a checker run without a checker model fails", async () => {
    const outcome = await runScout({
      scout,
      run,
      previousRun: null,
      tier: "checker",
      memory: { watches: [], standing: [], memories: [], alerts: [], closedAlerts: [], events: [] },
      host: fakeHost([]),
      query: fakeQuery([], {}),
      claudePath: "/bin/claude",
      cwd: "/w",
      signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ status: "failed" });
  });
});

describe("scoutRunPrompt", () => {
  const signal: ScoutSignal = {
    id: "sig_1",
    scoutId: "s",
    watchId: null,
    key: "eu-p95",
    name: "EU p95",
    recipe: { kind: "script", script: "recipes/eu-red.sh", args: ["p95"] },
    request: "",
    breachAfter: 2,
    expect: "below 130 ms",
    unit: null,
    limit: null,
    status: "breach",
    lastValue: "313 ms",
    lastNum: 313,
    lastNote: null,
    lastCheckedAt: "2026-12-19T15:00:00.000Z",
    requestedBy: { kind: "run" },
    createdAt: "2026-12-19T07:00:00.000Z",
    updatedAt: "2026-12-19T15:00:00.000Z",
  };
  const memory: ScoutRunMemory = {
    watches: [],
    standing: [signal],
    memories: [],
    alerts: [
      { itemId: "alr_1", dedupeKey: "red-eu", title: "EU p95 high", summary: "", severity: "P2", status: "firing", updatedAt: "2026-12-19T15:00:00.000Z" },
    ],
    closedAlerts: [
      {
        itemId: "alr_2",
        dedupeKey: "worker-errors-us",
        title: "Email worker US error logs above their limit",
        severity: "P2",
        status: "firing",
        closedAs: "resolved",
        closedBy: "ui",
        reason: "false_alarm",
        note: "Retries during the deploy.\nNormal.",
        closedAt: "2026-12-19T13:10:00.000Z",
      },
      {
        itemId: "alr_3",
        dedupeKey: null,
        title: "EU deploy stuck",
        severity: "P1",
        status: "silenced",
        closedAs: "silenced",
        closedBy: "mcp",
        reason: null,
        note: null,
        closedAt: "2026-12-19T15:00:00.000Z",
      },
    ],
    events: [
      { id: "evt_1", scoutId: "s", runId: "run_0", kind: "fix", title: "Fixed eu-red.sh window", bodyMd: "", createdAt: "2026-12-19T14:00:00.000Z" },
    ],
  };
  const now = new Date("2026-12-19T15:10:00.000Z");

  test("hands over the last analyst run, open alerts, events, and asks for a missing unit or limit", () => {
    const text = scoutRunPrompt(scout, run, { ...run, status: "succeeded", resultText: "Analyst one." }, memory, now);
    expect(text).toContain("## Your last analyst run");
    expect(text).toContain("Analyst one.");
    expect(text).toContain("- **P2 firing** `red-eu`: EU p95 high. Updated 10 min ago.");
    expect(text).toContain("- 70 min ago (fix): Fixed eu-red.sh window");
    expect(text).toContain("    - Number: last 313, no unit or limit; a breach after 2 in a row");
    expect(text).toContain("    - Recipe (script): bash recipes/eu-red.sh p95");
    expect(resolveTimes("from {{now-7d-1h}} to {{now}}", new Date("2026-12-19T12:00:00.500Z"))).toBe("from 2026-12-12T11:00:00Z to 2026-12-19T12:00:00Z");
    expect(checkerRunPrompt(run, memory, now)).toContain("## Your open alerts\n- **P2 firing** `red-eu`");
    expect(scoutSystemPrompt(scout)).toContain("## Correcting yourself");
  });

  test("lists the alerts people closed for the analyst only, and says how to learn from a false alarm", () => {
    const text = scoutRunPrompt(scout, run, null, memory, now);
    expect(text).toContain(
      '- `worker-errors-us` Email worker US error logs above their limit: closed as **false alarm** by a person 2 h ago. You reported it again since: it is firing now. Note: "Retries during the deploy. Normal."',
    );
    expect(text).toContain("- `alr_3` EU deploy stuck: closed as silenced by an agent 10 min ago. No note.");
    expect(checkerRunPrompt(run, memory, now)).not.toContain("worker-errors-us");
    expect(scoutSystemPrompt(scout)).toContain("## Learning from closed alerts");
    const feedback = { ...run, trigger: { kind: "feedback" as const, detail: { itemId: "alr_2", reason: "false_alarm" } } };
    expect(scoutRunPrompt(scout, feedback, null, memory, now)).toContain("closed one of your alerts as a false alarm");
  });

  test("puts the requests on the trigger first, and keeps the rest of the job", () => {
    const asked = { ...run, trigger: { kind: "manual" as const, detail: { reason: "re-check pr:o/r#812 now", alsoAsked: ["is EU done?"] } } };
    const text = scoutRunPrompt(scout, asked, null, { watches: [], standing: [], memories: [], alerts: [], closedAlerts: [], events: [] });
    expect(text).toContain("Someone asked for this run");
    expect(text).toContain("- re-check pr:o/r#812 now\n- is EU done?");
    expect(text).toContain("including due wakes");
    expect(scoutRunPrompt(scout, run, null, { watches: [], standing: [], memories: [], alerts: [], closedAlerts: [], events: [] })).not.toContain("Someone asked");
  });
});

describe("notebook and state helpers", () => {
  test("editOnce replaces exactly one occurrence", () => {
    expect(editOnce("a b c", "b", "x")).toBe("a x c");
    expect(() => editOnce("a b b", "b", "x")).toThrow("more than once");
    expect(() => editOnce("a", "z", "x")).toThrow("does not occur");
  });

  test("mergeState merges and removes null keys", () => {
    expect(mergeState({ a: 1, b: 2 }, { b: null, c: 3 })).toEqual({ a: 1, c: 3 });
  });
});

describe("toolLine", () => {
  test("says what a tool did in plain words", async () => {
    const { toolLine } = await import("./setup.ts");
    expect(toolLine("Bash", { command: "gh run list" })).toBe("Ran gh run list");
    expect(toolLine("Bash", { command: "df -k", description: "Check disk" })).toBe("Check disk");
    expect(toolLine("mcp__scout_setup__get_run", {}, "now")).toBe("Waiting for the run");
    expect(toolLine("mcp__scout_setup__save_scout", { name: "x" })).toBe("Saved the scout");
    expect(toolLine("mcp__github__list_pull_requests", {})).toBe("github: list pull requests");
  });
});
