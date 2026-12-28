import { type Task, TASK_PERSON, type TaskDetail, type UpdateTaskInput } from "@vector/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { fetchTask, updateTask } from "../api.ts";
import { useApp } from "../app-context.ts";
import { isTyping } from "../lib/keys.ts";
import { useStack, useWide } from "../lib/layout.ts";
import { type TaskGroups, TasksView } from "../views/Tasks.tsx";

/** `/tasks` and `/tasks/:taskId`: every task, forgotten ones first. */
export function TasksRoute() {
  const { taskId } = useParams();
  const navigate = useNavigate();
  const { tasks, taskReloads } = useApp();
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const wide = useWide();
  const stack = useStack("/tasks");

  useEffect(() => {
    if (!taskId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    fetchTask(taskId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) navigate("/tasks", { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, taskReloads, navigate]);

  const groups = useMemo<TaskGroups>(() => {
    const list = tasks ?? [];
    const by = (status: Task["status"]) => list.filter((t) => t.status === status && !t.stale);
    return {
      stale: list.filter((t) => t.stale).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)),
      in_progress: by("in_progress"),
      paused: by("paused"),
      stopped: by("stopped"),
      completed: by("completed"),
    };
  }, [tasks]);
  const order = useMemo(
    () => [...groups.stale, ...groups.in_progress, ...groups.paused, ...groups.stopped, ...groups.completed],
    [groups],
  );

  // Side by side, `/tasks` opens the task that most needs a look.
  useEffect(() => {
    if (wide && !taskId && order[0]) navigate(`/tasks/${order[0].id}`, { replace: true });
  }, [wide, taskId, order, navigate]);

  const focus = useMemo(() => {
    if (!detail || detail.id !== taskId) return null;
    // The list's `stale` follows the clock; the detail's is from its last fetch.
    const listed = tasks?.find((t) => t.id === taskId);
    return listed ? { ...detail, stale: listed.updatedAt === detail.updatedAt ? listed.stale : detail.stale } : detail;
  }, [detail, tasks, taskId]);

  const select = useCallback(
    (id: string) => {
      if (wide) navigate(`/tasks/${id}`, { preventScrollReset: true });
      else stack.open(`/tasks/${id}`, Boolean(taskId));
    },
    [wide, taskId, stack, navigate],
  );

  const onUpdate = useCallback(async (task: Task, patch: UpdateTaskInput, done: string) => {
    await updateTask(task.id, { ...patch, by: TASK_PERSON });
    toast.success(done, { description: task.title });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"]') || (e.key !== "j" && e.key !== "k")) return;
      const idx = order.findIndex((t) => t.id === taskId);
      const next = order[e.key === "j" ? idx + 1 : idx - 1];
      if (next) {
        e.preventDefault();
        select(next.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, taskId, select]);

  if (tasks === null) return null;
  return (
    <TasksView
      groups={groups}
      focus={focus}
      focusId={taskId}
      layout={wide ? "split" : taskId ? "detail" : "list"}
      onSelect={select}
      onBack={stack.back}
      onUpdate={onUpdate}
    />
  );
}
