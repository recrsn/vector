import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The Vector server the dev server sends API calls to.
const api = `http://127.0.0.1:${process.env.VECTOR_PORT ?? "4310"}`;

export default defineConfig({
  resolve: {
    alias: { "@vector/ui": fileURLToPath(new URL("../ui/src", import.meta.url)) },
  },
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": api,
      "/mcp": api,
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
