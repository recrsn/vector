import { ListTasksInputSchema, StartTaskInputSchema, UpdateTaskInputSchema } from "@vector/shared";
import type { TaskStore } from "./store.ts";

const flag = (value: string | null) => (value === null ? undefined : value === "true" || value === "1");

/** Handles /api/tasks; null when the path is something else. */
export async function handleTaskApi(tasks: TaskStore, req: Request, url: URL): Promise<Response | null> {
  if (url.pathname === "/api/tasks") {
    if (req.method === "GET") {
      const q = url.searchParams;
      const input = ListTasksInputSchema.parse({
        status: q.get("status") || undefined,
        open: flag(q.get("open")),
        stale: flag(q.get("stale")),
        owner: q.get("owner") || undefined,
        updatedBefore: q.get("updatedBefore") || undefined,
        search: q.get("search") || undefined,
        limit: q.has("limit") ? Number(q.get("limit")) : undefined,
      });
      return Response.json(await tasks.listTasks(input));
    }
    if (req.method === "POST") {
      const res = await tasks.startTask(StartTaskInputSchema.parse(await req.json()));
      return Response.json(res, { status: res.created ? 201 : 200 });
    }
    return null;
  }
  // The id or the URL-encoded key.
  const match = url.pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (!match) return null;
  const ref = decodeURIComponent(match[1]!);
  if (req.method === "GET") return Response.json({ task: await tasks.getTask(ref) });
  if (req.method === "PATCH") {
    return Response.json({ task: await tasks.updateTask(ref, UpdateTaskInputSchema.parse(await req.json())) });
  }
  return null;
}
