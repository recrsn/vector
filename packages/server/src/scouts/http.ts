import {
  ScoutInputSchema,
  ScoutPatchSchema,
  ScoutThreadCreateSchema,
  ScoutThreadMessageInputSchema,
  ScoutTrackSignalInputSchema,
  scoutSource,
  type ScoutDetail,
  type ScoutTrackSignalInput,
  type ScoutsOverview,
  type VectorItem,
  notebookSignalIds,
} from "@vector/shared";
import { z } from "zod";
import { VectorError, type VectorStore } from "../store.ts";
import { scoutCharts, scoutPulses } from "./pulse.ts";
import { scoutTimeline } from "./timeline.ts";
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

export async function scoutDetail(services: ScoutServices, vector: VectorStore, idOrName: string): Promise<ScoutDetail> {
  const scout = await services.store.getScout(idOrName);
  const [runs, revisions, timeline, watches, standing] = await Promise.all([
    services.store.listRuns(scout.id, 30),
    services.store.listRevisions(scout.id, 30),
    scoutTimeline(vector, services.store, scout, 60),
    services.store.watches.listWatches(scout.id),
    services.store.watches.standingSignals(scout.id),
  ]);
  return { ...scout, runs, revisions, timeline, watches, standing };
}

/**
 * Another agent or a person asks a scout to track a signal for a subject.
 * The watch is created pending if it does not exist; the scout starts its
 * window when it sees the subject ship. Asking again returns the same rows.
 */
export async function trackSignal(services: ScoutServices, scoutRef: string, input: ScoutTrackSignalInput, via: "agent" | "person") {
  const { store, manager } = services;
  const scout = await store.getScout(scoutRef);
  const by = { kind: via, name: input.requestedBy } as const;
  const { watch, created: watchCreated } = await store.watches.openWatch(scout.id, input.watch, by);
  const { signal, created } = await store.watches.upsertSignal(scout.id, watch.id, input.signal, by);
  let woke: { runId: string | null; skipped?: string } | null = null;
  if (input.wake) {
    if (!scout.enabled) woke = { runId: null, skipped: "The scout is off." };
    else {
      const res = await manager.dispatch(scout.id, {
        kind: "manual",
        detail: { by: "signal", requestedBy: input.requestedBy, watch: watch.key, signal: signal.key },
      });
      woke = { runId: res.run?.id ?? null, ...(res.skipped ? { skipped: res.skipped } : {}) };
    }
  }
  await manager.afterConfigChange(scout.id);
  return { scout: scout.name, watch: await store.watches.getWatch(scout.id, watch.id), signal, created, watchCreated, woke };
}

/** The viewer's zone as minutes east of UTC, from ?tz=; UTC when absent or bad. */
function tzOf(url: URL): number {
  const tz = Number(url.searchParams.get("tz") ?? 0);
  return Number.isInteger(tz) && Math.abs(tz) <= 14 * 60 ? tz : 0;
}

const SEVERITY_ORDER = { P0: 0, P1: 1, P2: 2, info: 3 } as const;

/** Pending decisions and firing alerts the scouts raised: decisions first, then by severity, newest first. */
async function needsYou(vector: VectorStore, names: string[]): Promise<VectorItem[]> {
  const lists = await Promise.all(
    names.flatMap((name) => [
      vector.listItems({ kind: "decision", status: "pending", source: scoutSource(name), limit: 50 }),
      vector.listItems({ kind: "alert", status: "firing", source: scoutSource(name), limit: 50 }),
    ]),
  );
  return lists
    .flat()
    .sort(
      (a, b) =>
        Number(a.kind === "alert") - Number(b.kind === "alert") ||
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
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
  vector: VectorStore,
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

  // An underscore cannot start a scout name, so this never hides a scout.
  if (path === "/api/scouts/_overview" && req.method === "GET") {
    const scouts = await store.listScouts();
    const body: ScoutsOverview = {
      pulses: await scoutPulses(store.database, tzOf(url)),
      needsYou: await needsYou(vector, scouts.map((s) => s.name)),
    };
    return Response.json(body);
  }

  const m = path.match(/^\/api\/scouts\/([^/]+)(?:\/(.*))?$/);
  if (!m) return null;
  const id = decodeURIComponent(m[1]!);
  const rest = m[2] ?? "";

  if (rest === "") {
    if (req.method === "GET") return Response.json({ scout: await scoutDetail(services, vector, id) });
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

  if (rest === "pulse" && req.method === "GET") {
    const scout = await store.getScout(id);
    const [pulse] = await scoutPulses(store.database, tzOf(url), Date.now(), scout.id);
    return Response.json({ pulse, needsYou: await needsYou(vector, [scout.name]) });
  }

  if (rest === "charts" && req.method === "GET") {
    const scout = await store.getScout(id);
    const watches = await store.watches.listWatches(scout.id);
    const standing = await store.watches.standingSignals(scout.id);
    const open = watches.filter((w) => w.status === "pending" || w.status === "watching");
    const keys = new Map(watches.map((w) => [w.id, w.key]));
    // The notebook draws the signals it names; the Signals section shows two others.
    const named = notebookSignalIds(scout.notebookMd);
    const [charts, notebook] = await Promise.all([
      scoutCharts(store.database, scout.id, [...standing, ...open.flatMap((w) => w.signals)], keys, { exclude: named }),
      scoutCharts(store.database, scout.id, [...standing, ...watches.flatMap((w) => w.signals)], keys, { only: named }),
    ]);
    return Response.json({ charts, notebook });
  }

  if (rest === "watches" && req.method === "GET") {
    const scout = await store.getScout(id);
    return Response.json(await store.watches.watchesView(scout.id));
  }

  if (rest === "signals" && req.method === "POST") {
    const input = ScoutTrackSignalInputSchema.parse(await req.json());
    const res = await trackSignal(services, id, input, "agent");
    return Response.json(res, { status: res.created ? 201 : 200 });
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
