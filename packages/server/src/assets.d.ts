// Files imported `with { type: "file" }` resolve to a path Bun.file can read.
declare module "*.png" {
  const path: string;
  export default path;
}
declare module "*.svg" {
  const path: string;
  export default path;
}
declare module "*.webmanifest" {
  const path: string;
  export default path;
}
declare module "*/sw.js" {
  const path: string;
  export default path;
}

/** The MCP Apps views as single HTML files, set by `bun run package`. */
declare const VECTOR_MCP_UI: Record<import("@vector/shared").McpUiView, string> | undefined;
