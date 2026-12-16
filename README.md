<img src="assets/icon.svg" width="64" height="64" alt="">

# Vector

Zero-LLM, agent-UI-first **Streamable HTTP MCP server + command-center web UI** built with **Bun**, **Kysely**, **SQLite (`bun:sqlite`)**, **React**, and **Tailwind CSS**.

Vector replaces high-volume structured approvals, alerts, and status feeds with deterministic deduplication, human triage, an immutable audit ledger, **MCP Events (`io.modelcontextprotocol/events`, SEP-3415)**, and **MCP UI (`io.modelcontextprotocol/ui`, SEP-1865)**.

## Quick Start

```bash
bun install
bun run build
bun run start
```

Or launch immediately with sample data (in-memory DB):

```bash
bun run start:demo
```

- **Web UI:** `http://127.0.0.1:4310/`
- **Streamable HTTP MCP:** `http://127.0.0.1:4310/mcp`
- **SQLite DB:** `~/.local/state/vector/vector.db` (override via `--db` or `VECTOR_DB_PATH`)

To expose Vector to linked agents over Tailscale or LAN:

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
| `update_item` | Update status (`acknowledged`, `resolved`, `silenced`, `withdrawn`, `archived`), `links`, or `metadata`. |
| `resolve_decision` | Answer a decision: `approved`, `denied`, `held`, or `answered` with `optionIds`, a free-text `answer`, or both. Gate access client-side per agent. |

### Decisions
- **Context.** `bodyMd` is limited markdown, shown under the summary: headings, paragraphs, bold, italic, strike, inline code, code blocks, bullet, numbered and task lists, quotes, tables, rules and http(s)/mailto links. Raw HTML and images show as plain text.
- **Choices.** Without `options` the person answers Approve or Deny. Each option has an `id`, a short `label`, an optional one-sentence `description` and an optional `style` (`primary` marks the recommended one). Set `multiSelect: true` to let the person pick several.
- **Own answer.** Every decision also offers "Something else": the person types an answer in their own words.
- **Result.** `resolution.action` is `approved`, `denied`, `held` or `answered`. For `answered`, `resolution.optionIds` holds the chosen ids in option order and `resolution.answer` holds the free text; the `decision.resolved` event also carries `choices`, the chosen labels. A free-text answer overrides any choice. `resolution.note` is an optional comment on the answer.

### MCP Events (`io.modelcontextprotocol/events` — SEP-3415)
- `events/list` — Catalogs `decision.resolved` and `alert.updated`.
- `events/subscribe` / `events/unsubscribe` — Supports `push` (SSE on `GET /mcp`), `poll`, and signed HMAC-SHA256 `webhook`.
- `events/poll` — Cursor-based catch-up (`afterCursor`) backed by SQLite so disconnected agents never miss a decision.
- Also supports standard MCP `resources/subscribe` on `vector://items/{id}`, `vector://decisions/pending`, and `vector://alerts/active`.

### MCP Apps (`io.modelcontextprotocol/ui`, spec 2026-01-26)
Hosts that support MCP Apps (T3 Code, Claude, and others) show these views inline under the tool call:
- `ui://vector/item`: one decision, alert or update, with its actions. Bound to every tool that returns an item.
- `ui://vector/list`: the result of `list_items`. Items that need the person come first; any row opens into the full card.

The views refresh from the server when they load, so a card in an old chat shows the current state. Actions go back through the host as `resolve_decision` or `update_item` calls. The views live in `packages/mcp-ui` and use the official `@modelcontextprotocol/ext-apps` SDK. Each view builds to one self-contained HTML file with no external requests. Hosts without MCP Apps get the same data as JSON text.

## Development & Tests

```bash
bun test
bun run typecheck
```

## Run as a background service

```bash
bun run package          # dist/vector (single binary) + dist/web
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
