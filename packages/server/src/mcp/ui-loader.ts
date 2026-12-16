import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpUiView } from "@vector/shared";

const FALLBACK_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Vector</title>
<style>
  body { margin: 0; padding: 16px; font: 14px/1.5 system-ui, sans-serif; color: #3c4643; }
</style>
</head>
<body>
  <p>The Vector view is not built. Run <code>bun run build</code>.</p>
</body>
</html>`;

export function loadMcpUiHtml(mcpUiDir: string | undefined, view: McpUiView): string {
  if (mcpUiDir) {
    const filePath = join(mcpUiDir, `${view}.html`);
    if (existsSync(filePath)) {
      return readFileSync(filePath, "utf-8");
    }
  }
  return FALLBACK_HTML;
}
