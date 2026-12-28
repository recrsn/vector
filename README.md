<img src="assets/icon.svg" width="64" height="64" alt="">

# Vector

Agent-UI-first **Streamable HTTP MCP server + command-center web UI** built with **Bun**, **Kysely**, **SQLite (`bun:sqlite`)**, **React**, and **Tailwind CSS**. The core needs no LLM. [Scouts](#scouts) are the one part that runs agents, on the **Claude Agent SDK**.

Vector replaces high-volume structured approvals, alerts, and status feeds with deterministic deduplication, human triage, an immutable audit ledger, **MCP Events (`io.modelcontextprotocol/events`, SEP-3415)**, and **MCP UI (`io.modelcontextprotocol/ui`, SEP-1865)**.

> [!WARNING]
> Vector has no login. Anyone who can reach its port can read and answer your decisions, and can run shell commands on the host through a scout. It listens on `127.0.0.1` by default. Keep it there, or put it behind a proxy or private network that checks who connects. Never expose it to the internet.

## Quick Start

```bash
bun install
bun run start
```

Bun serves the web app on the same port as the API. No build step is needed: Bun bundles the app on request.

Or launch immediately with sample data (in-memory DB):

```bash
bun run start:demo
```

- **Web UI:** `http://127.0.0.1:4310/`
- **Streamable HTTP MCP:** `http://127.0.0.1:4310/mcp`
- **SQLite DB:** `~/.local/state/vector/vector.db` (override via `--db` or `VECTOR_DB_PATH`)

To let agents on other machines reach Vector over a private network that you trust, such as a tailnet:

```bash
bun packages/server/src/index.ts --host 0.0.0.0 --port 4310
```

## MCP Capabilities

### Tools
| Tool | Purpose |
| --- | --- |
| `record_decision` | Record/upsert a pending decision (`category`, `severity`, `bodyMd`, `links`, `options`, `multiSelect`, `metadata`, `dedupeKey`). See [Decisions](#decisions). |
| `record_alert` | Record or update an alert (`firing` / `resolved`). `dedupeKey` is the alert's identity: each call updates it with the new data and adds a timeline entry, and a firing report reopens a resolved alert. |
| `record_update` | Record milestones and FYI updates without interrupting pending decisions. |
| `get_item` | Fetch full details, links, metadata, timeline, and latest resolution. |
| `list_items` | Filter items by `kind`, `category`, `status`, `severity`, `source`, or `search`. |
| `open_inbox` | Show the person's inbox: pending and held decisions, firing and acknowledged alerts. Opens full screen where the host allows it. |
| `update_item` | Update status (`acknowledged`, `resolved`, `silenced`, `withdrawn`, `archived`), `links`, or `metadata`. |
| `resolve_decision` | Answer a decision: `approved`, `denied`, `held`, or `answered` with `optionIds`, a free-text `answer`, or both. Gate access client-side per agent. |
| `start_task` | Track work with its planned phases. Safe to retry: an existing `key` returns that task unchanged. See [Tasks](#tasks). |
| `update_task` | Report progress: phases, results, links, notes and status in one call. |
| `get_task` | Read one task with its phases, results, links and history. |
| `list_tasks` | Short rows for overviews and audits. Filter by `status`, `open`, `stale`, `owner`, `updatedBefore` or `search`. |
| `list_scouts` | List scouts with their status, triggers and last run. |
| `get_scout` | Read one scout: instructions, notebook, state, triggers and recent runs. |
| `save_scout` | Create a scout, or update the one with this name. See [Scouts](#scouts). |
| `run_scout` | Start a scout run now. A busy scout gets one follow-up run. |

### Decisions
- **Context.** `bodyMd` is limited markdown, shown under the summary: headings, paragraphs, bold, italic, strike, inline code, code blocks, bullet, numbered and task lists, quotes, tables, rules and http(s)/mailto links. Raw HTML and images show as plain text.
- **Choices.** Without `options` the person answers Approve or Deny. Each option has an `id`, a short `label`, an optional one-sentence `description` and an optional `style` (`primary` marks the recommended one). Set `multiSelect: true` to let the person pick several.
- **Own answer.** Every decision also offers "Something else": the person types an answer in their own words.
- **Result.** `resolution.action` is `approved`, `denied`, `held` or `answered`. For `answered`, `resolution.optionIds` holds the chosen ids in option order and `resolution.answer` holds the free text; the `decision.resolved` event also carries `choices`, the chosen labels. A free-text answer overrides any choice. `resolution.note` is an optional comment on the answer.

### Tasks
A task is work with one or more planned phases. The **Tasks** tab shows which phase each task is on, who owns it, what is done, and the pull requests, plans and threads that show it.

- **Complete means complete.** A phase finishes only with a `result` that says what was done. A task is `completed` only when every phase is done, and finishing the last phase completes it.
- **Ending early.** `stopped` means the work ended with phases left, and `paused` means it will continue. Both need a `note` that says why. A stopped task takes no phase work until someone sets it to `in_progress`.
- **Plan changes.** `addPhases` adds phases and reopens a completed task. `removePhases` takes only phases that never started, needs a `note`, and stays in the history.
- **Forgotten work.** An open task is stale when it is in progress with no update for `staleAfterHours` (default 48), when it is past its `resumeAt`, or when it is paused for 7 days with no `resumeAt`. Stale tasks come first in the Tasks tab, and the tab shows their count. Agents find them with `list_tasks` and `stale: true`.
- **Links.** `http(s)`, `t3-thread://`, `slack://` and `vector://items/<id>` URLs, on the task or on a phase.
- **HTTP.** `GET /api/tasks`, `POST /api/tasks`, `GET /api/tasks/<id or key>` and `PATCH /api/tasks/<id or key>` take the same fields. URL-encode the key.

### MCP Events (`io.modelcontextprotocol/events` — SEP-3415)
- `events/list` — Catalogs `decision.created`, `decision.resolved` and `alert.updated`. `decision.created` fires once per new decision; recording again with the same `dedupeKey` while it is open emits nothing. `decision.resolved` carries the metadata passed to `resolve_decision` as `resolutionMetadata`.
- `events/subscribe` / `events/unsubscribe` — Supports `push` (SSE on `GET /mcp`), `poll`, and signed HMAC-SHA256 `webhook`.
- `events/poll` — Cursor-based catch-up (`afterCursor`) backed by SQLite so disconnected agents never miss a decision.
- Also supports standard MCP `resources/subscribe` on `vector://items/{id}`, `vector://decisions/pending`, and `vector://alerts/active`.

### MCP Apps (`io.modelcontextprotocol/ui`, spec 2026-01-26)
Hosts that support MCP Apps (T3 Code, Claude, and others) show these views inline under the tool call:
- `ui://vector/item`: one decision, alert or update, with its actions. Bound to every tool that returns an item.
- `ui://vector/list`: the result of `list_items` and `open_inbox`. Items that need the person come first; any row opens into the full card. When the host offers full screen, **Open inbox** expands it into the full inbox: lists for the inbox, updates and recent items, search across every item, the chosen item with all its actions and alert timeline, `j`/`k` to move and `/` to search. It refreshes every 20 s and after each action.

The views refresh from the server when they load, so a card in an old chat shows the current state. Actions go back through the host as `resolve_decision` or `update_item` calls. The views live in `packages/mcp-ui` and use the official `@modelcontextprotocol/ext-apps` SDK. Each view builds to one self-contained HTML file with no external requests. Hosts without MCP Apps get the same data as JSON text.

## Scouts

A scout is a monitoring agent that Vector runs on the Claude Agent SDK. Each scout has:

- **Instructions** in Markdown: what to watch, how to judge it, when to report.
- **A notebook**: a Markdown document the scout keeps current between runs. Every change keeps a revision. You can read and edit it in the web UI (**Scouts** tab).
- **A state**: a small JSON object for cursors, baselines and counters.
- **Triggers** that start runs:
  - `interval`: every N minutes while the scout is on.
  - `event`: when a Vector item is created, updated or resolved, filtered by kind, source, category and severity, with a cooldown. A scout never wakes on its own items.
  - `webhook`: `POST /api/scouts/<name>/trigger` with header `x-vector-scout-token: <token>` (or `?token=`). The scout sees the request body.
  - You can always start a run by hand (web UI, `run_scout`, or `POST /api/scouts/<name>/run`).

During a run the scout uses its own tools on an in-process MCP server: `read_notebook`, `write_notebook`, `edit_notebook`, `get_state`, `update_state`, `record_alert`, `record_update`, `record_decision`, `wait_for_decision`, `list_items`, `get_item`, `notify` and `send_webhook`. Items it records have the source `scout:<name>`, and their dedupe keys are scoped to the scout. `notify` records an update that the web app shows as a desktop notification. `send_webhook` posts JSON to a named target and signs it with `x-vector-signature-256` when the target has a secret.

**Setup threads.** The New scout and Edit pages have a chat with an authoring agent beside the form. Tell it what to watch. It asks questions, looks around the machine for context (it has every tool, like a scout), writes the instructions and thresholds, picks triggers, seeds the notebook and state, and can start a test run. Each message resumes the same Claude session, so it remembers the conversation. The API is `/api/scout-threads` (`POST` to create, `POST /:id/messages`, `POST /:id/cancel`, `GET /:id`, `GET ?scout=<name>`). Sessions are saved under `~/.claude/projects/`, and each thread works in `<db dir>/scouts/_setup/<thread id>/`.

**Runs.** One run per scout at a time; triggers that fire during a run fold into one follow-up run. Each run keeps its trigger, outcome, cost, turns, final summary and an activity log. Runs still going when Vector stops are marked `interrupted` on the next start.

**Limits.** A scout runs Claude Code with every tool and no permission prompts (`bypassPermissions`), in its own folder under `<db dir>/scouts/<name>/` unless you set `cwd`. It loads your user settings, so your user MCP servers, skills and `CLAUDE.md` apply. Per scout you set the model (default `claude-opus-5-5`) and optional effort, max turns, dollar budget and timeout (all unlimited unless set).

**Security.** The scout API (`/api/scouts`, `/api/scout-threads`, `save_scout`, `run_scout`) has no authentication. A scout runs shell commands as your user, so anyone who can reach Vector's port can run commands on the host. Keep Vector on `127.0.0.1`, or on a network you trust such as your tailnet. `GET /api/scouts` and `get_scout` return webhook tokens and signing secrets.

**Loops.** Two scouts with event triggers can wake each other. Filter event triggers by source (or set a cooldown) to prevent loops.

**Requirements.** Vector runs the `claude` executable it finds on its `PATH`. Install Claude Code and sign in (`claude` then `/login`, or set `ANTHROPIC_API_KEY`). `vector service install` saves your shell's `PATH` into the launchd or systemd unit, so run it from a shell where `claude` works.

## Development & Tests

```bash
bun run dev       # restarts the server on server changes, hot-reloads the web app
bun test
bun run typecheck
```

## Run as a background service

```bash
bun run package          # dist/vector: one binary with the web app and MCP views inside
                         # cross-compile: bun run package --target=bun-linux-x64
bun run install:service  # installs to ~/.local/share/vector, links ~/.local/bin/vector, starts the service
vector service status    # or: vector service uninstall
```

The service is a launchd agent (`local.vector.server`, logs in `~/Library/Logs/vector/`) on macOS and a systemd user unit (`vector.service`) on Linux. The database stays in `~/.local/state/vector/vector.db` across reinstalls.

## Waiting for an answer

Agents that cannot continue without a decision can block for it:

- `record_decision` with `waitSeconds` (up to 55) records the decision and waits for the answer in the same call.
- `wait_for_decision` with `itemId` keeps waiting. If the result has `timedOut: true`, call it again.
- Over HTTP: `GET /api/items/<id>/wait?timeout=50`.

The result carries the item and `resolution`, including the person's note. This works in any MCP client, including clients without MCP Events support.

## Install as an app

Open the web UI in Chrome, Edge or Safari and choose **Install** (or **Add to Dock** or **Add to Home Screen**). Vector then opens in its own window and starts while offline. To get a notification for urgent items (P0 and P1 that need you), open the command menu (⌘K) and choose **Notify me about urgent items**. Notifications fire while Vector is open, including in the background. There is no push server.

## License

[MIT](LICENSE). Scouts depend on the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk), which is not open source: Anthropic's own terms apply to it. The rest of Vector works without scouts.
