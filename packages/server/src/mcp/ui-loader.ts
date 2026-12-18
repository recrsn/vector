import { resolve } from "node:path";
import type { McpUiView } from "@vector/shared";

const views = new Map<McpUiView, Promise<string>>();

/**
 * One MCP Apps view as a single HTML file: MCP Apps load views with no
 * resource domains, so every script and style is inline. A packaged binary
 * carries the views; from source they build on first use.
 */
export function loadMcpUiHtml(view: McpUiView): Promise<string> {
  if (typeof VECTOR_MCP_UI !== "undefined") return Promise.resolve(VECTOR_MCP_UI[view]);
  let html = views.get(view);
  if (!html) {
    html = buildMcpUiView(view);
    views.set(view, html);
    html.catch(() => views.delete(view));
  }
  return html;
}

/** Build a view from packages/mcp-ui into one HTML file. Also used by the package script. */
export async function buildMcpUiView(view: McpUiView): Promise<string> {
  // A computed name keeps the Tailwind plugin out of the compiled binary.
  const pluginName = "bun-plugin-tailwind";
  const tailwind = (await import(pluginName)).default;
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, `../../../mcp-ui/${view}.html`)],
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
