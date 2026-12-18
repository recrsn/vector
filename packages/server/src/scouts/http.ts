import {
  ScoutInputSchema,
  ScoutPatchSchema,
  ScoutThreadCreateSchema,
  ScoutThreadMessageInputSchema,
  type ScoutDetail,
} from "@vector/shared";
import { z } from "zod";
import { VectorError } from "../store.ts";
import type { ScoutManager } from "./manager.ts";
import type { SetupManager } from "./setup.ts";
import type { ScoutStore } from "./store.ts";
import type { ScoutThreadStore } from "./threads.ts";

export interface ScoutServices {
  store: ScoutStore;
  manager: ScoutManager;
  threads: ScoutThreadStore;
  setup: SetupManager;
}

export async function scoutDetail(services: ScoutServices, idOrName: string): Promise<ScoutDetail> {
  const scout = await services.store.getScout(idOrName);
  const [runs, revisions] = await Promise.all([
    services.store.listRuns(scout.id, 30),
    services.store.listRevisions(scout.id, 30),
  ]);
  return { ...scout, runs, revisions };
}

/** Read the inbound webhook body as JSON, or as text when it is not JSON. */
async function readTriggerBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Handles /api/scouts routes. Returns null for any other path. */
export async function handleScoutApi(
  services: ScoutServices,
  req: Request,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/scouts")) return null;
  const { store, manager } = services;

  if (path === "/api/scouts") {
    if (req.method === "GET") return Response.json({ scouts: await store.listScouts() });
    if (req.method === "POST") {
      const input = ScoutInputSchema.parse(await req.json());
      const scout = await store.createScout(input);
      await manager.afterConfigChange(scout.id);
      return Response.json({ scout: await store.getScout(scout.id) }, { status: 201 });
    }
  }

  const m = path.match(/^\/api\/scouts\/([^/]+)(?:\/(.*))?$/);
  if (!m) return null;
  const id = decodeURIComponent(m[1]!);
  const rest = m[2] ?? "";

  if (rest === "") {
    if (req.method === "GET") return Response.json({ scout: await scoutDetail(services, id) });
    if (req.method === "PATCH") {
      const patch = ScoutPatchSchema.parse(await req.json());
      const scout = await store.updateScout(id, patch);
      await manager.afterConfigChange(scout.id);
      return Response.json({ scout: await store.getScout(scout.id) });
    }
    if (req.method === "DELETE") {
      const scout = await store.getScout(id);
      await store.deleteScout(scout.id);
      manager.notifyDeleted(scout.id);
      return Response.json({ ok: true });
    }
  }

  if (rest === "notebook" && req.method === "PUT") {
    const body = z.object({ bodyMd: z.string(), note: z.string().max(400).optional() }).parse(await req.json());
    const scout = await store.getScout(id);
    const revision = await store.writeNotebook(scout.id, body.bodyMd, { note: body.note ?? "Edited by a person" });
    await manager.afterConfigChange(scout.id);
    return Response.json({ revision });
  }

  const revMatch = rest.match(/^notebook\/revisions\/(\d+)$/);
  if (revMatch && req.method === "GET") {
    const scout = await store.getScout(id);
    const revision = await store.getRevision(scout.id, Number(revMatch[1]));
    if (!revision) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json({ revision });
  }

  if (rest === "state" && req.method === "PUT") {
    const body = z.object({ state: z.record(z.string(), z.unknown()) }).parse(await req.json());
    const scout = await store.getScout(id);
    await store.setState(scout.id, body.state);
    await manager.afterConfigChange(scout.id);
    return Response.json({ ok: true });
  }

  if (rest === "run" && req.method === "POST") {
    const scout = await store.getScout(id);
    const res = await manager.dispatch(scout.id, { kind: "manual", detail: { by: "web" } });
    return Response.json(res, { status: res.run ? 201 : 200 });
  }

  // Inbound webhook trigger: the token in a header or ?token=.
  if (rest === "trigger" && req.method === "POST") {
    const scout = await store.getScout(id);
    const token = req.headers.get("x-vector-scout-token") ?? url.searchParams.get("token");
    if (token !== scout.webhookToken) throw new VectorError("Invalid scout token", "FORBIDDEN", 403);
    if (!scout.triggers.some((t) => t.kind === "webhook")) {
      throw new VectorError("This scout has no webhook trigger", "NO_WEBHOOK_TRIGGER", 409);
    }
    const body = await readTriggerBody(req);
    const res = await manager.dispatch(scout.id, { kind: "webhook", detail: { body } });
    return Response.json(res, { status: res.run ? 202 : 200 });
  }

  const runMatch = rest.match(/^runs\/([^/]+)(\/cancel)?$/);
  if (runMatch) {
    const scout = await store.getScout(id);
    const run = await store.getRunDetail(decodeURIComponent(runMatch[1]!));
    if (run.scoutId !== scout.id) return Response.json({ error: "Not found" }, { status: 404 });
    if (!runMatch[2] && req.method === "GET") return Response.json({ run });
    if (runMatch[2] && req.method === "POST") {
      const cancelled = manager.cancel(run.id);
      if (!cancelled) throw new VectorError("The run is not queued or running", "NOT_ACTIVE", 409);
      return Response.json({ ok: true });
    }
  }

  return Response.json({ error: "Not found" }, { status: 404 });
}

/**
 * Handles /api/scout-threads routes, the setup threads with the authoring
 * agent. They sit outside /api/scouts so no scout name can hide them.
 */
export async function handleThreadApi(services: ScoutServices, req: Request, url: URL): Promise<Response | null> {
  const path = url.pathname;
  if (path !== "/api/scout-threads" && !path.startsWith("/api/scout-threads/")) return null;
  const { store, threads, setup } = services;

  if (path === "/api/scout-threads/context" && req.method === "GET") {
    return Response.json({ context: await setup.context() });
  }

  if (path === "/api/scout-threads") {
    // ?scout=<id or name>: that scout's latest thread, or null.
    if (req.method === "GET") {
      const ref = url.searchParams.get("scout");
      if (!ref) return Response.json({ error: "Pass ?scout=" }, { status: 400 });
      const scout = await store.getScout(ref);
      return Response.json({ thread: await threads.latestForScout(scout.id) });
    }
    if (req.method === "POST") {
      const body = ScoutThreadCreateSchema.parse(await req.json().catch(() => ({})));
      const scoutId = body.scoutId ? (await store.getScout(body.scoutId)).id : null;
      return Response.json({ thread: await threads.createThread(scoutId) }, { status: 201 });
    }
  }

  const m = path.match(/^\/api\/scout-threads\/([^/]+)(?:\/(messages|cancel))?$/);
  if (!m) return Response.json({ error: "Not found" }, { status: 404 });
  const id = decodeURIComponent(m[1]!);
  if (!m[2] && req.method === "GET") return Response.json({ thread: await threads.getThread(id) });
  if (m[2] === "messages" && req.method === "POST") {
    const { message } = ScoutThreadMessageInputSchema.parse(await req.json());
    return Response.json({ thread: await setup.send(id, message) }, { status: 202 });
  }
  if (m[2] === "cancel" && req.method === "POST") {
    if (!setup.cancel(id)) throw new VectorError("The agent is not working on this thread", "NOT_ACTIVE", 409);
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}
