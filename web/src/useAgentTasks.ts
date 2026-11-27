import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MachineApi, ServerMessage, Socket } from "./api";
import type { AgentTask, AgentsContext } from "./agents";
import type { Transcript } from "./transcript";

/**
 * The session's subagents as the server tracks them, for agent rows and the "working" strip.
 * When a background agent ends, the conversation gets a line saying so, and its steps and
 * report are read from its file (they don't stream to the page).
 */
export function useAgentTasks({
  sessionId,
  socket,
  api,
  transcript,
  rerender,
  busy,
}: {
  sessionId: string;
  socket: Socket;
  api: MachineApi;
  transcript: { current: Transcript };
  rerender: () => void;
  busy: boolean;
}): { tasks: AgentTask[]; ctx: AgentsContext } {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const prev = useRef(new Map<string, AgentTask>());

  const loadSteps = useCallback(
    async (toolUseId: string) => {
      try {
        const r = await api.agentSteps(sessionId, toolUseId);
        const t = transcript.current;
        let changed = r.facts ? t.setAgentFacts([r.facts]) : false;
        for (const m of r.messages) changed = t.add(m, false) || changed;
        if (changed) rerender();
      } catch {
        // Not there yet, or the file is mid-write: the next look will get it.
      }
    },
    [api, sessionId, transcript, rerender],
  );

  useEffect(() => {
    setTasks([]);
    prev.current = new Map();
  }, [sessionId]);

  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
        const list = msg.type === "agents" ? msg.agents : msg.type === "snapshot" ? msg.agents : undefined;
        if (!list) return;
        setTasks(list);
        // A background agent that was running and has now ended reported back to Claude.
        let changed = false;
        for (const task of list) {
          const before = prev.current.get(task.taskId);
          if (before?.status === "running" && task.status !== "running" && task.toolUseId) {
            if (task.background) changed = transcript.current.agentBack(task.toolUseId, task.status, task.endedAt ?? Date.now()) || changed;
            void loadSteps(task.toolUseId);
          }
        }
        prev.current = new Map(list.map((t) => [t.taskId, t]));
        if (changed) rerender();
      }),
    [socket, sessionId, transcript, rerender, loadSteps],
  );

  const stop = useCallback((taskId: string) => socket.send({ type: "stop_agent", sessionId, taskId }), [socket, sessionId]);
  const ctx = useMemo<AgentsContext>(() => {
    const byTool = new Map<string, AgentTask>();
    for (const t of tasks) if (t.toolUseId) byTool.set(t.toolUseId, t);
    return { byTool, busy, loadSteps, stop };
  }, [tasks, busy, loadSteps, stop]);
  return { tasks, ctx };
}
