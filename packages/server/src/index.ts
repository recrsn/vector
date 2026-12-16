import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createDatabase } from "./db/client.ts";
import { createVectorApp } from "./http.ts";
import { seedDemoData } from "./seed.ts";
import { installService, serviceStatus, uninstallService } from "./service.ts";
import { VectorStore } from "./store.ts";

const USAGE = `Usage:
  vector [serve] [--host H] [--port P] [--db PATH] [--web-dir DIR] [--demo]
  vector service install [--host H] [--port P] [--db PATH] [--web-dir DIR]
  vector service uninstall
  vector service status`;

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    host: { type: "string", default: process.env.VECTOR_HOST ?? "127.0.0.1" },
    port: { type: "string", default: process.env.VECTOR_PORT ?? "4310" },
    db: {
      type: "string",
      default:
        process.env.VECTOR_DB_PATH ?? join(homedir(), ".local", "state", "vector", "vector.db"),
    },
    "web-dir": { type: "string", default: process.env.VECTOR_WEB_DIR },
    demo: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

const host = String(values.host);
const port = Number.parseInt(String(values.port), 10) || 4310;

/** A compiled binary runs from Bun's virtual filesystem. */
const compiled = import.meta.dir.startsWith("/$bunfs");

/** Web assets: the flag, then `web/` beside the binary, then the repo build. */
function resolveWebDir(): string | null {
  const candidates = [
    values["web-dir"] ? resolve(String(values["web-dir"])) : null,
    join(dirname(process.execPath), "web"),
    compiled ? null : resolve(import.meta.dir, "../../web/dist"),
  ];
  return candidates.find((c): c is string => Boolean(c && existsSync(join(c, "index.html")))) ?? null;
}

/** MCP Apps views: `mcp-ui/` inside the web assets (release layout), then the repo build. */
function resolveMcpUiDir(webDir: string | undefined): string | undefined {
  const candidates = [
    webDir ? join(webDir, "mcp-ui") : null,
    compiled ? null : resolve(import.meta.dir, "../../mcp-ui/dist"),
  ];
  return candidates.find((c): c is string => Boolean(c && existsSync(join(c, "item.html")))) ?? undefined;
}

async function serve() {
  const dbPath = values.demo && !process.env.VECTOR_DB_PATH ? ":memory:" : String(values.db);
  const staticDir = resolveWebDir() ?? undefined;
  const baseUrl = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;

  const dbCtx = await createDatabase(dbPath);
  const store = new VectorStore(dbCtx.db);
  if (values.demo) await seedDemoData(store);

  const app = createVectorApp({
    store,
    baseUrl,
    staticDir,
    mcpUiDir: resolveMcpUiDir(staticDir),
  });

  const server = Bun.serve({
    hostname: host,
    port,
    // Above the 55 s ask wait and the 25 s SSE heartbeat.
    idleTimeout: 120,
    fetch: (req) => app.fetch(req),
  });

  console.log(`Vector running at ${baseUrl}`);
  console.log(`  Web UI:   ${baseUrl}/${staticDir ? "" : " (assets not found; run the build)"}`);
  console.log(`  MCP HTTP: ${baseUrl}/mcp`);
  console.log(`  Database: ${dbPath}`);

  const shutdown = async () => {
    app.close();
    server.stop(true);
    await dbCtx.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

function service(action: string | undefined) {
  if (action === "install") {
    if (!compiled) {
      throw new Error("Install the service from the packaged binary: run `bun run package` first.");
    }
    console.log(
      installService({
        command: process.execPath,
        host,
        port,
        dbPath: resolve(String(values.db)),
        webDir: resolveWebDir(),
      }),
    );
  } else if (action === "uninstall") {
    console.log(uninstallService());
  } else if (action === "status") {
    console.log(serviceStatus());
  } else {
    console.error(USAGE);
    process.exit(2);
  }
}

const [command = "serve", sub] = positionals;
if (values.help) {
  console.log(USAGE);
} else if (command === "serve") {
  await serve();
} else if (command === "service") {
  try {
    service(sub);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
} else {
  console.error(USAGE);
  process.exit(2);
}
