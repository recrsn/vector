// Build the release: one `vector` binary with the web app and the MCP Apps
// views inside it. Cross-compile with a Bun target, e.g.
// `bun run package --target=bun-linux-x64`.
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildMcpUiViews } from "@vector/mcp-ui/build";
import tailwind from "bun-plugin-tailwind";

const root = resolve(import.meta.dir, "..");
const out = join(root, "dist");
const target = (process.argv.find((a) => a.startsWith("--target="))?.slice("--target=".length) ??
  `bun-${process.platform}-${process.arch}`) as Bun.Build.CompileTarget;

const views = await buildMcpUiViews();

rmSync(out, { recursive: true, force: true });
const result = await Bun.build({
  entrypoints: [join(root, "packages/server/src/index.ts")],
  compile: { target, outfile: join(out, "vector") },
  minify: true,
  plugins: [tailwind],
  define: { VECTOR_MCP_UI: JSON.stringify(views) },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(`Packaged ${join(out, "vector")} (${target})`);
