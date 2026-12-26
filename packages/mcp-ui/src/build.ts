import { resolve } from "node:path";
import { MCP_UI_RESOURCES, type McpUiView } from "@vector/shared";
import tailwind from "bun-plugin-tailwind";

const PACKAGE_ROOT = resolve(import.meta.dir, "..");

/** Build one MCP Apps view into a single self-contained HTML file. */
export async function buildMcpUiView(view: McpUiView): Promise<string> {
  const result = await Bun.build({
    entrypoints: [resolve(PACKAGE_ROOT, `${view}.html`)],
    compile: true,
    target: "browser",
    minify: true,
    plugins: [tailwind],
  });
  if (!result.success) throw new AggregateError(result.logs, `The ${view} view did not build.`);
  const page = result.outputs.find((o) => o.path.endsWith(".html"));
  if (!page) throw new Error(`The ${view} view built no HTML.`);
  return page.text();
}

/** Build every MCP Apps view for embedding in a packaged binary. */
export async function buildMcpUiViews(): Promise<Record<McpUiView, string>> {
  const names = Object.keys(MCP_UI_RESOURCES) as McpUiView[];
  const entries = await Promise.all(names.map(async (v) => [v, await buildMcpUiView(v)] as const));
  return Object.fromEntries(entries) as Record<McpUiView, string>;
}
