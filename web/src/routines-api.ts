import { createContext, useContext } from "react";
import { apiBase, LOCAL } from "./api";
import type { PermissionMode } from "../../server/protocol";

// Routines, timers and watchers: the page's side of server/routines-routes.ts.
// The types mirror server/orchestrator.ts and server/conditions.ts.

export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export type Condition =
  | { type: "away"; minutes: number }
  | { type: "back"; minutes: number }
  | { type: "time"; after: string; before?: string }
  | { type: "days"; days: Weekday[] };

export type Target = { kind: "new"; cwd: string } | { kind: "session"; sessionId: string };

export type Schedule =
  | { kind: "cron"; cron: string }
  | { kind: "once"; at: string }
  | { kind: "when"; conditions: Condition[]; cooldownMinutes: number };

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  target: Target;
  schedule: Schedule;
  enabled: boolean;
  /** Its runs' permission mode. Absent: as the session would have it. */
  mode?: PermissionMode | null;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  lastSessionId: string | null;
  waitingSince: string | null;
  waitingReason: string | null;
  done: boolean;
  /** Made by Claude with its routine tools; absent when made on this page. */
  madeBy?: { kind: "claude"; sessionId: string | null } | null;
  nextRun: string | null;
}

export interface Run {
  id: string;
  routineId: string;
  name: string;
  at: string;
  reason: "schedule" | "manual" | "retry";
  outcome: "started" | "waiting" | "skipped" | "failed";
  sessionId: string | null;
  detail: string | null;
}

export interface RoutinesOverview {
  routines: Routine[];
  runs: Run[];
  presence: { lastSeenAt: string; awayMinutes: number };
  timeZone: string;
}

export interface RoutineInput {
  name: string;
  prompt: string;
  target: Target;
  schedule: Schedule;
  enabled: boolean;
  mode: PermissionMode | null;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  return body as T;
}

const send = (method: string, url: string, body?: unknown) =>
  fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

/** Routines on one machine: each machine runs its own. */
export function routinesFor(machine: string) {
  const base = apiBase(machine);
  return {
    list: () => fetch(`${base}/routines`).then((r) => json<RoutinesOverview>(r)),
    create: (input: RoutineInput) => send("POST", `${base}/routines`, input).then((r) => json<{ routine: Routine }>(r)),
    update: (id: string, patch: Partial<RoutineInput>) =>
      send("PATCH", `${base}/routines/${encodeURIComponent(id)}`, patch).then((r) => json<{ routine: Routine }>(r)),
    remove: (id: string) => send("DELETE", `${base}/routines/${encodeURIComponent(id)}`).then((r) => json<{ ok: true }>(r)),
    run: (id: string) => send("POST", `${base}/routines/${encodeURIComponent(id)}/run`).then((r) => json<{ run: Run | null }>(r)),
    checkCron: (expr: string) =>
      fetch(`${base}/routines/cron?${new URLSearchParams({ expr })}`).then((r) => json<{ ok: boolean; error?: string; next: string[] }>(r)),
  };
}
export type RoutinesApi = ReturnType<typeof routinesFor>;

export const routinesApi = routinesFor(LOCAL);

/** The routines API for the machine the Routines view shows. */
export const RoutinesApiContext = createContext<RoutinesApi>(routinesApi);
export const useRoutinesApi = () => useContext(RoutinesApiContext);
