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
    // A computed name keeps the @vector/mcp-ui builder and Tailwind plugin out of the compiled binary.
    const builder = "@vector/mcp-ui/build";
    html = import(builder).then((m: typeof import("@vector/mcp-ui/build")) => m.buildMcpUiView(view));
    views.set(view, html);
    html.catch(() => views.delete(view));
  }
  return html;
}
