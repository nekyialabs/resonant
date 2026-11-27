// What Claude Code is running in the background for one session: shells started with
// run_in_background (or moved there) and Monitors. Subagents are kept by agent-tasks.ts. Claude Code sends
// the whole set again whenever it changes (background_tasks_changed); task_started adds what
// was asked and when. Kept per process, so a page that opens later gets the set in its snapshot.

import type { BackgroundTask } from "./protocol.js";

interface Started {
  toolUseId?: string;
  prompt?: string;
  startedAt: number;
}

interface ChangedTask {
  task_id?: unknown;
  task_type?: unknown;
  subagent_type?: unknown;
  description?: unknown;
  parent_task_id?: unknown;
  ambient?: unknown;
}

export class BackgroundTasks {
  private tasks: BackgroundTask[] = [];
  private started = new Map<string, Started>();

  get list(): BackgroundTask[] {
    return this.tasks;
  }

  /** Reads one SDK message. Returns true when the set the page shows changed. */
  note(message: unknown): boolean {
    const m = message as { type?: string; subtype?: string; task_id?: unknown; tool_use_id?: unknown; prompt?: unknown; tasks?: unknown };
    if (m?.type !== "system") return false;
    if (m.subtype === "task_started" && typeof m.task_id === "string") {
      const had = this.started.get(m.task_id);
      this.started.set(m.task_id, {
        toolUseId: typeof m.tool_use_id === "string" ? m.tool_use_id : had?.toolUseId,
        // A resumed run may come without its prompt: keep the first one.
        prompt: typeof m.prompt === "string" ? m.prompt : had?.prompt,
        startedAt: had?.startedAt ?? Date.now(),
      });
      // It may have joined the set before its task_started: fill in what the set lacked.
      const i = this.tasks.findIndex((t) => t.taskId === m.task_id);
      if (i < 0) return false;
      this.tasks[i] = this.withStart(this.tasks[i]);
      return true;
    }
    if (m.subtype === "background_tasks_changed" && Array.isArray(m.tasks)) {
      const before = new Map(this.tasks.map((t) => [t.taskId, t.startedAt]));
      this.tasks = (m.tasks as ChangedTask[])
        // Subagents have their own list and rows (agent-tasks.ts).
        .filter((t) => typeof t?.task_id === "string" && t.task_type !== "local_agent")
        .map((t) =>
          this.withStart({
            taskId: String(t.task_id),
            type: typeof t.task_type === "string" ? t.task_type : "task",
            description: typeof t.description === "string" ? t.description : "",
            subagentType: typeof t.subagent_type === "string" ? t.subagent_type : undefined,
            parentTaskId: typeof t.parent_task_id === "string" ? t.parent_task_id : undefined,
            ambient: t.ambient === true ? true : undefined,
            startedAt: before.get(String(t.task_id)) ?? Date.now(),
          }),
        );
      // Forget the start of tasks long gone, so the map doesn't grow forever.
      const live = new Set(this.tasks.map((t) => t.taskId));
      if (this.started.size > 200) for (const id of this.started.keys()) if (!live.has(id)) this.started.delete(id);
      return true;
    }
    return false;
  }

  /** The process ended: nothing it ran is running any more. */
  clear(): boolean {
    if (!this.tasks.length) return false;
    this.tasks = [];
    return true;
  }

  private withStart(task: BackgroundTask): BackgroundTask {
    const s = this.started.get(task.taskId);
    if (!s) return task;
    return { ...task, startedAt: s.startedAt, toolUseId: s.toolUseId ?? task.toolUseId, prompt: s.prompt ?? task.prompt };
  }
}
