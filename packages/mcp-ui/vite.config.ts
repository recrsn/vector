// One self-contained HTML file per view. MCP Apps views load with no
// resource domains, so every script and style must be inline. Vite cannot
// inline a multi-entry build (it splits shared chunks), so the build script
// runs this config once per view: VIEW=item, then VIEW=list.
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const VIEWS = ["item", "list"] as const;
const view = process.env.VIEW as (typeof VIEWS)[number] | undefined;
if (!view || !VIEWS.includes(view)) {
  throw new Error(`Set VIEW to one of: ${VIEWS.join(", ")}`);
}

export default defineConfig({
  resolve: {
    alias: { "@vector/ui": fileURLToPath(new URL("../ui/src", import.meta.url)) },
  },
  plugins: [react(), tailwindcss(), viteSingleFile()],
  build: {
    outDir: "dist",
    emptyOutDir: false,
    rollupOptions: { input: `${view}.html` },
  },
});
