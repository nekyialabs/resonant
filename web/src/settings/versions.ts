import { useCallback, useEffect, useRef, useState } from "react";
import { apiFor, LOCAL, type MachineInfo, type VersionInfo } from "../api";

/** Compare "2.1.332" and "2.1.340": negative when a is older. Unknown parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export const newer = (latest: string | null | undefined, current: string | null | undefined) =>
  Boolean(latest && current && compareVersions(latest, current) > 0);

/**
 * Paired machines whose Resonant was built from a different commit than this one's. Machines on
 * different commits may disagree about what a page asks for, so Settings says so.
 */
export function mismatched(machines: MachineInfo[]): MachineInfo[] {
  const here = machines.find((m) => m.id === LOCAL)?.commit;
  if (!here) return [];
  return machines.filter((m) => m.id !== LOCAL && m.online && m.commit !== here);
}

export type VersionState = { info: VersionInfo | null; error: string; restarting: boolean };

/**
 * Each online machine's versions, refreshed every 2 seconds while one of them is updating
 * (or restarting after an update), otherwise only when asked.
 */
export function useVersions(machines: MachineInfo[]) {
  const [state, setState] = useState<Record<string, VersionState>>({});
  const restarting = useRef(new Map<string, number>());
  const ids = machines.filter((m) => m.online).map((m) => m.id);
  const key = ids.join(",");

  const load = useCallback((id: string) => {
    return apiFor(id)
      .versions()
      .then((info) => {
        if (restarting.current.has(id)) {
          // Back after a restart (a new process has no job), or the install failed so there's no restart coming.
          if (!info.job || info.job.state === "failed") restarting.current.delete(id);
          // Still installing: the restart's grace period starts from the last answer.
          else restarting.current.set(id, Date.now());
        }
        setState((s) => ({ ...s, [id]: { info, error: "", restarting: restarting.current.has(id) } }));
      })
      .catch((err: Error) => {
        const since = restarting.current.get(id);
        const stillRestarting = since !== undefined && Date.now() - since < 90_000;
        if (!stillRestarting) restarting.current.delete(id);
        setState((s) => ({ ...s, [id]: { info: s[id]?.info ?? null, error: stillRestarting ? "" : err.message, restarting: stillRestarting } }));
      });
  }, []);

  const reload = useCallback(() => Promise.all(key.split(",").filter(Boolean).map(load)), [key, load]);
  useEffect(() => void reload(), [reload]);

  const busy = Object.values(state).some((v) => v.info?.job?.state === "running" || v.restarting);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [busy, reload]);

  /** Note that a machine is about to restart, so a failed fetch reads as "restarting", not an error. */
  const expectRestart = (id: string) => restarting.current.set(id, Date.now());

  return { state, reload, load, expectRestart };
}
