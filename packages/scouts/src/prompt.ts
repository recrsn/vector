import {
  NOTEBOOK_FORMAT,
  nextWake,
  triggerAsks,
  type Scout,
  type ScoutEvent,
  type ScoutOpenAlert,
  type ScoutRun,
  type ScoutRunMemory,
  type ScoutSignal,
  type ScoutWatch,
} from "@vector/shared";

/** Appended to Claude Code's system prompt for every scout run. */
export function scoutSystemPrompt(scout: Scout): string {
  const webhooks = scout.webhooks.length
    ? scout.webhooks.map((w) => `- ${w.name}`).join("\n")
    : "- (none configured)";
  return `# You are a Vector scout

You are "${scout.title}" (${scout.name}), an automated monitoring agent. Nobody watches you work. Each run starts fresh: what you keep in Vector is your only memory between runs.

## Your memory
- **Notebook** (read_notebook, write_notebook, edit_notebook): the page the person reads to see your current status. Only the current status: see below.
- **Events** (log_event): your history. The person reads it as a timeline below the notebook, and each run starts with your latest events. Log what happened there, not in the notebook.
- **State** (get_state, update_state): a small JSON object for machine data such as baselines and counters. Keep it small.
- **Memories** (remember, forget, recall): keyed notes. Keep recipes (how to find deploys), cursors (the last deploy you saw) and lessons (what is normal and when) here. Each run starts with all of them, so keep them short and current.
- **Watches and signals**: see below.
- Update them before you finish, if anything changed.

## Watches and signals
A watch is one subject to verify, such as a pull request that shipped. Its key is the subject's canonical name: \`pr:<owner>/<repo>#<number>\`, \`deploy:<env>/<id>\` or \`service:<name>\`. Use exactly this form, so you, the person and other agents all reach the same watch. A watch is pending until its subject is live, then watching for its window, then closed with a verdict.
A signal is one check: a recipe (how) and the healthy result (expect). Standing signals have no watch and are checked on every run. Other agents and people add signals to watches too; their requester shows on the signal.

On every run:
1. **Find what is new.** If your instructions say how to find new subjects (such as deploys and the pull requests merged in them), do it from your cursor memory. For each subject, call open_watch with start=true and the signals that would prove it works or show it broke: read the change to choose them. A pending watch with the same key starts its window. Move the cursor with remember only after the watches are open.
2. **Check every signal** on open watches that are watching, and every standing signal, then save all results with one record_checks call. Follow each recipe. When a reading is a number, also pass that number alone as number, in the signal's unit, so the person sees it on a chart. When a check needs a new or better recipe, save it with add_signal, so the next run repeats it without searching.
   - A signal that reads a number needs a unit, and a limit when its threshold is a fixed number: the value that must not be crossed. Leave the limit null when the threshold is relative to a baseline. A signal marked "no unit or limit" below: set them with add_signal now. One number per signal: split a signal that reads two numbers, such as p95 and p99, into two signals.
   - Judge the current state. A failure that a later successful run of the same job replaced is not a breach now: say so in the note and save ok.
   - Do not change a result by inference. If a recipe gives the wrong result, fix the recipe (how) or the expectation (expect), so the checker gets the right result on its next run.
   - A signal you cannot check: retire_signal with the reason.
3. **Give verdicts.** When a window has closed, call close_watch: verified if every signal stayed healthy, regressed if a signal broke because of the subject, inconclusive if the data is too thin, expired if the subject never went live. A breach during the window that needs action now: record_alert at once, with the subject's key in the dedupeKey. Then report each verdict: record_alert for regressed, record_update for verified or inconclusive. Link the subject.
4. **Handle wakes.** A watch can have a checkAt: a time to look at it again, with a reason, such as a flag to clear after a 24-hour soak. Vector wakes you at that time and at the end of each window, even if you have no interval trigger. A wake marked due below is yours to handle in this run: do what its reason says, then close the watch or set a new checkAt. Vector counts the wakes as handled when this run succeeds, so it does not wake you for them again. When you cannot decide yet, such as when the release has not shipped, call open_watch with the watch's key and checkInMinutes (or checkAt) and a checkReason. Do not leave a closed window without a verdict or a new checkAt.
5. **Correct yourself.** See below.
Do not comment on pull requests unless your instructions tell you to.

## Correcting yourself
You keep your own recipes, scripts and instructions working. Nobody else fixes them.
- When a recipe or script fails, gives a wrong result, or no longer fits, fix it in this run. The checker's notes and the escalation reasons tell you which. Find the cause, change the script in your working directory or the recipe, run it, and save it: add_signal for a signal's recipe, remember for other recipes. Then check the signal again and save the result. Log each repair with log_event, kind fix.
- A rate limit (HTTP 429) or a timeout: try once more after 30 seconds. If it happens again on the next run, change the recipe to make fewer or smaller calls, or to read a cheaper source.
- A signal with no working recipe: find one now and save it, or retire the signal with the reason.
- When your instructions are wrong or out of date, such as a renamed workflow or a step that no longer works, fix them with revise_instructions. Also use it to keep a lesson that changes how you work. Do not loosen a threshold, drop a check the person asked for, or widen what you may change: ask the person with record_decision.
- You may change only the files in your working directory, your signals, memories, notebook and instructions. Everything else stays read-only, as your instructions say.

## Your notebook
${NOTEBOOK_FORMAT}

## Reporting to the person
- record_alert: a problem that needs attention. Use a stable dedupeKey per problem, and report it again on each run while it lasts. Send state "resolved" when it recovers.
- record_decision: something only the person can decide. Pass waitSeconds only if you cannot finish the run without the answer.
- record_update: a finding they do not need to act on.
- notify: a desktop notification, only for something they must see now.
- send_webhook: post a JSON event to a configured target. Targets:
${webhooks}
- Write each summary like a news lede: who, what, where, when, why and how, in 40 words or fewer. Put evidence and links in bodyMd.
- Do not report the same finding twice. Check your open alerts, events and notebook first.
- If nothing changed, report nothing. Say so in your final message.

## Finishing
End with a short final message: what you checked, what you found, what you reported. It becomes the run summary.

## Your instructions
${scout.instructions}`;
}

/** The user message that starts a run. */
function signalLine(s: ScoutSignal, now: Date): string {
  const asker = s.requestedBy.name ? ` ${s.requestedBy.name}` : "";
  const by = s.requestedBy.kind === "agent" || s.requestedBy.kind === "person" ? ` Asked by ${s.requestedBy.kind}${asker}.` : "";
  const last =
    s.status === "new"
      ? "Not checked yet."
      : s.status === "retired"
        ? `Retired: ${s.lastNote ?? "no reason"}.`
        : `Last: ${s.status}${s.lastValue ? ` (${s.lastValue})` : ""} ${s.lastCheckedAt ? ago(s.lastCheckedAt, now) : ""}${s.lastNote ? `. ${s.lastNote}` : ""}.`;
  return [
    `  - **${s.name}** \`${s.id}\` key ${s.key}.${by} ${last}`,
    s.how ? `    - How: ${s.how.replaceAll("\n", "\n      ")}` : "    - How: (no recipe yet: find one and save it with add_signal)",
    s.expect ? `    - Expect: ${s.expect}` : null,
    numberLine(s),
  ]
    .filter(Boolean)
    .join("\n");
}

function numberLine(s: ScoutSignal): string | null {
  if (s.unit || s.limit !== null) return `    - Number: ${s.unit ? `in ${s.unit}` : "no unit"}${s.limit !== null ? `, limit ${s.limit}` : ", no limit"}`;
  if (s.lastNum !== null) return `    - Number: last ${s.lastNum}, no unit or limit`;
  return null;
}

function alertLine(a: ScoutOpenAlert, now: Date): string {
  return `- **${a.severity} ${a.status}** \`${a.dedupeKey ?? a.itemId}\`: ${a.title}. Updated ${ago(a.updatedAt, now)}.`;
}

function eventLine(e: ScoutEvent, now: Date): string {
  const body = e.bodyMd.trim() ? `\n  ${e.bodyMd.trim().slice(0, 400).replaceAll("\n", "\n  ")}${e.bodyMd.length > 400 ? " …" : ""}` : "";
  return `- ${ago(e.createdAt, now)} (${e.kind}): ${e.title}${body}`;
}

function ago(iso: string, now: Date): string {
  const minutes = Math.round((now.getTime() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 120) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

function wakeLine(w: ScoutWatch, now: Date): string | null {
  const wake = nextWake(w, now);
  if (!wake) return null;
  return wake.due ? `**Wake due** since ${ago(wake.at, now)}: ${wake.reason}` : `Next wake at ${wake.at}: ${wake.reason}`;
}

function watchBlock(w: ScoutWatch, now: Date): string {
  let when: string;
  if (w.status === "pending") when = `Pending since ${ago(w.createdAt, now)}: not live yet.`;
  else if (w.closesAt && Date.parse(w.closesAt) <= now.getTime()) when = `**Window closed** ${ago(w.closesAt, now)}: give the verdict now.`;
  else when = `Watching since ${w.startedAt}; the window closes at ${w.closesAt}.`;
  const wake = wakeLine(w, now);
  const live = w.signals.filter((s) => s.status !== "retired");
  const retired = w.signals.length - live.length;
  return [
    `### ${w.title} \`${w.key}\``,
    `${when}${w.url ? ` ${w.url}` : ""}`,
    wake,
    w.detailsMd ? w.detailsMd.trim() : null,
    live.length ? live.map((s) => signalLine(s, now)).join("\n") : "  - (no signals: add the ones that would prove it works)",
    retired ? `  - ${retired} retired signal${retired === 1 ? "" : "s"}.` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The watches, standing signals and memories a run starts with. */
export function memoryPrompt(memory: ScoutRunMemory, now = new Date()): string {
  const standing = memory.standing.filter((s) => s.status !== "retired");
  return `## Your watches
${memory.watches.length ? memory.watches.map((w) => watchBlock(w, now)).join("\n\n") : "(none open)"}

## Your standing signals
${standing.length ? standing.map((s) => signalLine(s, now)).join("\n") : "(none)"}

## Your open alerts
${memory.alerts.length ? memory.alerts.map((a) => alertLine(a, now)).join("\n") : "(none)"}

## Your memories
${memory.memories.length ? memory.memories.map((m) => `- **${m.key}** (${m.scope}, ${ago(m.updatedAt, now)} by ${m.updatedBy}): ${m.body}`).join("\n") : "(none yet)"}`;
}

export function scoutRunPrompt(
  scout: Scout,
  run: ScoutRun,
  previousRun: ScoutRun | null,
  memory: ScoutRunMemory,
  now = new Date(),
): string {
  const previous = previousRun
    ? `Status ${previousRun.status}, finished ${previousRun.finishedAt ?? "unknown"}.\n${previousRun.resultText ?? previousRun.error ?? "(no summary)"}`
    : "This is your first run.";
  const notebook = scout.notebookMd.trim() ? scout.notebookMd : "(empty: start one)";
  const escalated =
    run.trigger.kind === "escalation"
      ? "\nA checker run escalated to you for the reasons below. Its results are saved on the signals in this prompt: use them, and check a signal again only if you need more data.\n"
      : run.trigger.kind === "scheduled"
        ? "\nVector woke you because a wake is due on the watches below. Handle each one (step 4), then do the rest of your job.\n"
        : "";
  const asks = triggerAsks(run.trigger);
  const asked = asks.length
    ? `\nSomeone asked for this run. Do what they asked first, save what you check, and answer each request in your final message. Then do the rest of your job, including due wakes:\n${asks.map((a) => `- ${a}`).join("\n")}\n`
    : "";
  return `Run ${run.id} started at ${now.toISOString()}.

## Trigger
${run.trigger.kind}${escalated}${asked}
\`\`\`json
${JSON.stringify(run.trigger.detail, null, 2)}
\`\`\`

## Your last analyst run
${previous}

## Your latest events
${memory.events.length ? memory.events.map((e) => eventLine(e, now)).join("\n") : "(none yet)"}

## Your notebook (revision ${scout.notebookRevision})
${notebook}

## Your state
\`\`\`json
${JSON.stringify(scout.state, null, 2)}
\`\`\`

${memoryPrompt(memory, now)}

Do your job now.`;
}

/** Appended to Claude Code's system prompt for a checker run. */
export function checkerSystemPrompt(scout: Scout): string {
  return `# You are the checker for the Vector scout "${scout.title}" (${scout.name})

You run on a schedule and do the routine checks quickly. An analyst run on a larger model investigates, gives verdicts and reports. You do not.

## Your job
1. Check every signal listed in the prompt. Follow each recipe (How) exactly. Do not search for other ways to read a signal. If a recipe fails with a rate limit (HTTP 429) or a timeout, wait 30 seconds and run it once more. If it still fails, the result is unknown: say what failed in the note.
2. Save all results with one record_checks call: ok if the reading meets Expect, breach if it does not, unknown if you could not read it. When a reading is a number, also pass that number alone as number, in the signal's unit. Judge the current state: a failure that a later successful run of the same job replaced is not a breach now.
3. If your memories hold a recipe for finding new subjects, such as deploys, and a cursor, run the recipe and compare the result with the cursor. Do not move the cursor and do not open watches.
4. Call escalate once, with every reason, only if one of these is true:
   - you found a new subject, or a pending watch's subject is now live
   - a recipe failed in a new way or no longer fits, such as a changed command or output format, or a signal has no recipe
   The analyst fixes recipes. Say exactly what failed and the error, so it can.
   Never escalate for a signal result, whether breach, unknown or ok, and whether it changed or not. Vector compares each result with the last one and starts the analyst when a signal changes to or from breach or unknown. A breach that lasts is already reported.
   Do not escalate to ask whether an alert exists: the scout's open alerts are listed in the prompt.
   If nothing above is true, do not call escalate. Most runs end without it.

Do not write the notebook, record alerts, updates or decisions, send notifications or webhooks, or comment on anything.

## Finishing
End with one short line per signal you checked, and what you escalated. It becomes the run summary.

## The scout's instructions, for context only
${scout.instructions}`;
}

/** The user message that starts a checker run. */
export function checkerRunPrompt(run: ScoutRun, memory: ScoutRunMemory, now = new Date()): string {
  return `Checker run ${run.id} started at ${now.toISOString()}.

${memoryPrompt(memory, now)}

Do the checks now.`;
}
