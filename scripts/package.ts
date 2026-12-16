// Build a self-contained release in dist/: a compiled `vector` binary, its web assets,
// and the MCP Apps views in web/mcp-ui.
// Cross-compile with a Bun target, e.g. `bun run package --target=bun-linux-x64`.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

const root = resolve(import.meta.dir, "..");
const out = join(root, "dist");
const target = process.argv.find((a) => a.startsWith("--target="))?.slice("--target=".length);
const targetArgs = target ? [`--target=${target}`] : [];

await $`bun run build`.cwd(root);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await $`bun build --compile --minify ${targetArgs} packages/server/src/index.ts --outfile ${join(out, "vector")}`.cwd(root);
cpSync(join(root, "packages/web/dist"), join(out, "web"), { recursive: true });
cpSync(join(root, "packages/mcp-ui/dist"), join(out, "web", "mcp-ui"), { recursive: true });
console.log(`Packaged ${out}/vector (${target ?? "host"}) and ${out}/web`);
