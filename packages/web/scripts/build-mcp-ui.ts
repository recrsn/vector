import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const webRoot = resolve(import.meta.dir, "..");
const distDir = join(webRoot, "dist");
const outDir = join(distDir, "mcp-ui");
mkdirSync(outDir, { recursive: true });

// Reuse the compiled Tailwind CSS from Vite's dist/assets/*.css so MCP UI widgets share the exact design tokens & classes with zero external requests.
const assetsDir = join(distDir, "assets");
const cssFiles = readdirSync(assetsDir).filter((f) => f.endsWith(".css"));
const inlineCss = cssFiles
  .map((f) => readFileSync(join(assetsDir, f), "utf-8"))
  .join("\n");

async function buildWidget(entry: string, outName: string, title: string) {
  const result = await Bun.build({
    entrypoints: [join(webRoot, "src/mcp-ui", entry)],
    target: "browser",
    format: "esm",
    minify: true,
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });

  if (!result.success) {
    for (const log of result.logs) {
      console.error(log);
    }
    process.exit(1);
  }

  const jsCode = await result.outputs[0]!.text();
  const safeJs = jsCode.replace(/<\/script>/gi, "<\\/script>");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>${inlineCss}</style>
</head>
<body>
<div id="root"></div>
<script type="module">${safeJs}</script>
</body>
</html>`;

  writeFileSync(join(outDir, outName), html, "utf-8");
  console.log(`Built MCP UI widget: dist/mcp-ui/${outName} (${Math.round(html.length / 1024)} KB)`);
}

await buildWidget("DecisionWidget.tsx", "decision.html", "Vector Decision");
await buildWidget("InboxWidget.tsx", "inbox.html", "Vector Inbox");
