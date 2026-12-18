import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import {
  ListItemsInputSchema,
  RecordAlertInputSchema,
  RecordDecisionInputSchema,
  RecordUpdateInputSchema,
  ResolveDecisionInputSchema,
  UpdateItemInputSchema,
  WaitForDecisionInputSchema,
} from "@vector/shared";
import { z } from "zod";
import { VectorMcpServer } from "./mcp/server.ts";
import { handleScoutApi, handleThreadApi, type ScoutServices } from "./scouts/http.ts";
import { VectorError, type VectorStore } from "./store.ts";

export interface VectorServerOptions {
  store: VectorStore;
  scouts: ScoutServices;
  baseUrl: string;
  staticDir?: string;
  mcpUiDir?: string;
}

const encoder = new TextEncoder();

export function createVectorApp(options: VectorServerOptions) {
  const { store, staticDir } = options;
  const mcp = new VectorMcpServer(store, {
    scouts: options.scouts,
    baseUrl: options.baseUrl,
    mcpUiDir: options.mcpUiDir,
  });

  const uiClients = new Set<ReadableStreamDefaultController<Uint8Array>>();

  // SSE comment lines keep idle streams open through proxies and timeouts.
  const ping = encoder.encode(": ping\n\n");
  const heartbeat = setInterval(() => {
    for (const ctrl of uiClients) {
      try {
        ctrl.enqueue(ping);
      } catch {
        uiClients.delete(ctrl);
      }
    }
  }, 25_000);

  const broadcast = (type: string, data: unknown) => {
    const chunk = encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    for (const ctrl of uiClients) {
      try {
        ctrl.enqueue(chunk);
      } catch {
        uiClients.delete(ctrl);
      }
    }
  };
  const unsubscribeUi = store.onChange((change) => broadcast(change.type, change));
  const unsubscribeScouts = options.scouts.manager.onChange((change) => broadcast(change.type, change));
  const unsubscribeThreads = options.scouts.setup.onChange((change) => broadcast(change.type, change));

  async function handleApi(req: Request, url: URL): Promise<Response> {
    const path = url.pathname;

    if (path === "/api/health" && req.method === "GET") {
      return Response.json({ ok: true, service: "vector", version: "0.1.0" });
    }

    if (path === "/api/stats" && req.method === "GET") {
      const stats = await store.getStats(
        mcp.getActiveSessionCount(),
        await mcp.getActiveSubscriberCount(),
      );
      return Response.json(stats);
    }

    if (path === "/api/events" && req.method === "GET") {
      let activeController: ReadableStreamDefaultController<Uint8Array> | null =
        null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          activeController = controller;
          uiClients.add(controller);
          controller.enqueue(encoder.encode("event: connected\ndata: {}\n\n"));
        },
        cancel() {
          if (activeController) {
            uiClients.delete(activeController);
          }
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        },
      });
    }

    if (path === "/api/ledger" && req.method === "GET") {
      const limit = Number.parseInt(url.searchParams.get("limit") ?? "100", 10);
      const entries = await store.listLedger(
        Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 300) : 100,
      );
      return Response.json({ entries });
    }

    if (path === "/api/items" && req.method === "GET") {
      const parsed = ListItemsInputSchema.parse({
        kind: url.searchParams.get("kind") || undefined,
        category: url.searchParams.get("category") || undefined,
        status: url.searchParams.get("status") || undefined,
        severity: url.searchParams.get("severity") || undefined,
        source: url.searchParams.get("source") || undefined,
        search: url.searchParams.get("search") || undefined,
        since: url.searchParams.get("since") || undefined,
        limit: url.searchParams.get("limit")
          ? Number.parseInt(url.searchParams.get("limit")!, 10)
          : 100,
      });
      const items = await store.listItems(parsed);
      return Response.json({ items });
    }

    if (path === "/api/items" && req.method === "POST") {
      const body = (await req.json()) as Record<string, unknown>;
      const kind = body.kind ?? "decision";
      if (kind === "decision") {
        const res = await store.recordDecision(
          RecordDecisionInputSchema.parse(body),
        );
        return Response.json(res, { status: 201 });
      }
      if (kind === "alert") {
        const res = await store.recordAlert(RecordAlertInputSchema.parse(body));
        return Response.json(res, { status: 201 });
      }
      if (kind === "update") {
        const res = await store.recordUpdate(
          RecordUpdateInputSchema.parse(body),
        );
        return Response.json(res, { status: 201 });
      }
      throw new VectorError(`Invalid kind: ${String(kind)}`, "INVALID_KIND", 400);
    }

    const scoutResponse = (await handleThreadApi(options.scouts, req, url)) ?? (await handleScoutApi(options.scouts, req, url));
    if (scoutResponse) return scoutResponse;

    const waitMatch = path.match(/^\/api\/items\/([^/]+)\/wait$/);
    if (waitMatch && req.method === "GET") {
      const input = WaitForDecisionInputSchema.parse({
        itemId: decodeURIComponent(waitMatch[1]!),
        timeoutSeconds: url.searchParams.has("timeout")
          ? Number.parseInt(url.searchParams.get("timeout")!, 10)
          : undefined,
      });
      const res = await store.waitForDecision(input.itemId, input.timeoutSeconds * 1000, req.signal);
      return Response.json(res);
    }

    const resolveMatch = path.match(/^\/api\/items\/([^/]+)\/resolve$/);
    if (resolveMatch && req.method === "POST") {
      const itemId = decodeURIComponent(resolveMatch[1]!);
      const body = (await req.json()) as Record<string, unknown>;
      const input = ResolveDecisionInputSchema.parse({ ...body, itemId });
      const res = await store.resolveDecision(input, "ui");
      return Response.json(res);
    }

    const itemMatch = path.match(/^\/api\/items\/([^/]+)$/);
    if (itemMatch) {
      const itemId = decodeURIComponent(itemMatch[1]!);
      if (req.method === "GET") {
        const item = await store.getItem({ itemId });
        if (!item) {
          return Response.json({ error: "Not found" }, { status: 404 });
        }
        return Response.json({ item });
      }
      if (req.method === "PATCH") {
        const body = (await req.json()) as Record<string, unknown>;
        const input = UpdateItemInputSchema.parse({ ...body, itemId });
        const res = await store.updateItem(input, "ui");
        return Response.json(res);
      }
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  }

  /** Hashed assets cache forever; the shell, manifest and worker always revalidate. */
  function staticHeaders(path: string): HeadersInit {
    if (path.startsWith("/assets/")) {
      return { "cache-control": "public, max-age=31536000, immutable" };
    }
    if (path.endsWith(".webmanifest")) {
      return { "content-type": "application/manifest+json", "cache-control": "no-cache" };
    }
    if (path === "/sw.js") {
      return { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" };
    }
    if (path.endsWith(".html")) return { "cache-control": "no-cache" };
    return {};
  }

  function serveStatic(url: URL): Response {
    if (!staticDir || !existsSync(staticDir)) {
      return new Response(
        "Vector Web UI not built yet. Run `bun run build` or `bun run dev:web`.",
        { status: 503, headers: { "content-type": "text/plain" } },
      );
    }

    const reqPath = url.pathname === "/" ? "/index.html" : url.pathname;
    const safePath = normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const candidate = join(staticDir, safePath);

    if (existsSync(candidate) && !candidate.endsWith("/")) {
      return new Response(Bun.file(candidate), { headers: staticHeaders(safePath) });
    }

    const indexPath = join(staticDir, "index.html");
    if (existsSync(indexPath)) {
      return new Response(Bun.file(indexPath), { headers: staticHeaders("/index.html") });
    }

    return new Response("Not Found", { status: 404 });
  }

  return {
    mcp,
    close() {
      clearInterval(heartbeat);
      unsubscribeUi();
      unsubscribeScouts();
      unsubscribeThreads();
      mcp.close();
      for (const ctrl of uiClients) {
        try {
          ctrl.close();
        } catch {
          // ignore
        }
      }
      uiClients.clear();
    },
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);

      // Basic CORS for local dev (Vite on :5173 -> server on :4310)
      if (req.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
            "access-control-allow-headers":
              "content-type, mcp-session-id, last-event-id, x-vector-scout-token",
            "access-control-expose-headers": "mcp-session-id",
          },
        });
      }

      try {
        let res: Response;
        if (url.pathname === "/mcp") {
          res = await mcp.handleHttpRequest(req);
        } else if (url.pathname.startsWith("/api/")) {
          res = await handleApi(req, url);
        } else {
          res = serveStatic(url);
        }

        res.headers.set("access-control-allow-origin", "*");
        res.headers.set("access-control-expose-headers", "mcp-session-id");
        return res;
      } catch (err) {
        if (err instanceof VectorError) {
          return Response.json(
            { error: err.message, code: err.code },
            {
              status: err.statusCode,
              headers: { "access-control-allow-origin": "*" },
            },
          );
        }
        if (err instanceof z.ZodError) {
          return Response.json(
            { error: "Validation error", details: err.flatten() },
            { status: 400, headers: { "access-control-allow-origin": "*" } },
          );
        }
        return Response.json(
          { error: err instanceof Error ? err.message : "Internal error" },
          { status: 500, headers: { "access-control-allow-origin": "*" } },
        );
      }
    },
  };
}
