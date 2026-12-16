import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FALLBACK_DECISION_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Vector Decision</title>
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #0a0b0e; color: #e5e7eb; padding: 16px; }
  .card { background: #111318; border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 16px; }
  .muted { color: #9ca3af; font-size: 13px; }
</style>
</head>
<body>
  <div class="card">
    <strong>Vector Decision Widget</strong>
    <p class="muted">Run <code>bun run build</code> to compile the interactive MCP UI bundle.</p>
  </div>
</body>
</html>`;

const FALLBACK_INBOX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Vector Inbox</title>
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #0a0b0e; color: #e5e7eb; padding: 16px; }
  .card { background: #111318; border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 16px; }
  .muted { color: #9ca3af; font-size: 13px; }
</style>
</head>
<body>
  <div class="card">
    <strong>Vector Inbox Widget</strong>
    <p class="muted">Run <code>bun run build</code> to compile the interactive MCP UI bundle.</p>
  </div>
</body>
</html>`;

export function loadMcpUiHtml(
  mcpUiDir: string | undefined,
  widget: "decision" | "inbox",
): string {
  if (mcpUiDir) {
    const filePath = join(mcpUiDir, `${widget}.html`);
    if (existsSync(filePath)) {
      return readFileSync(filePath, "utf-8");
    }
  }
  return widget === "decision" ? FALLBACK_DECISION_HTML : FALLBACK_INBOX_HTML;
}
