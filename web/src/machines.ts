import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiFor, LOCAL, Socket, type MachineInfo, type SessionSummary } from "./api";
import { onAgentRenamed } from "./agent";
import { attachOutbox } from "./outbox";
import { attachGifs } from "./gifs";

/**
 * A session and the machine it lives on. Session ids are unique across machines. `offline`:
 * the machine can't be reached right now, so this is the list it last sent, shown dimmed.
 */
export type Row = SessionSummary & { machine: string; offline?: boolean };

// The last list each paired machine sent, so its sessions stay in the sidebar (dimmed)
// while it's switched off, even after a reload.
const CACHE = (machine: string) => `clod.sessions.${machine}`;
const CACHE_ROWS = 300;
function readCache(machine: string): SessionSummary[] {
  try {
    const list = JSON.parse(localStorage.getItem(CACHE(machine)) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function writeCache(machine: string, list: SessionSummary[]) {
  try {
    localStorage.setItem(CACHE(machine), JSON.stringify(list.slice(0, CACHE_ROWS)));
  } catch {
    // private window or full storage: the list just won't survive a reload
  }
}
export function forgetCache(machine: string) {
  try {
    localStorage.removeItem(CACHE(machine));
  } catch {
    // nothing to forget
  }
}

const PLACEHOLDER: MachineInfo = { id: LOCAL, name: "", local: true, online: true };

/**
 * Every machine this Resonant reaches: one WebSocket and one session list each. The local
 * machine is always there; a paired one gets a socket while it's online. While it's offline
 * its last known sessions stay in the list, marked offline.
 */
export function useMachines(onLogout: () => void) {
  const [machines, setMachines] = useState<MachineInfo[]>([PLACEHOLDER]);
  const socketsRef = useRef(new Map<string, Socket>());
  const [sockets, setSockets] = useState<ReadonlyMap<string, Socket>>(new Map());
  const [connected, setConnected] = useState<Record<string, boolean>>({});
  const [everConnected, setEverConnected] = useState<Record<string, boolean>>({});
  const [lists, setLists] = useState<Record<string, SessionSummary[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const timers = useRef(new Map<string, number>());

  const asked = useRef(new Map<string, number>());
  const refresh = useCallback(
    (machine: string) => {
      asked.current.set(machine, Date.now());
      apiFor(machine)
        .sessions()
        .then((r) => {
          setLists((l) => ({ ...l, [machine]: r.sessions }));
          if (machine !== LOCAL) writeCache(machine, r.sessions);
          setErrors(({ [machine]: _, ...rest }) => rest);
        })
        .catch((err: Error) => {
          if (machine === LOCAL && /signed in/i.test(err.message)) onLogout();
          else setErrors((e) => ({ ...e, [machine]: err.message }));
        });
    },
    [onLogout],
  );

  const refreshAll = useCallback(() => {
    for (const id of socketsRef.current.keys()) refresh(id);
  }, [refresh]);

  const reloadMachines = useCallback(
    () =>
      api
        .machines()
        .then((r) => setMachines(r.machines))
        .catch(() => {}),
    [],
  );

  useEffect(() => {
    void reloadMachines();
    const timer = setInterval(reloadMachines, 30_000);
    const stop = onAgentRenamed(() => void reloadMachines());
    return () => {
      clearInterval(timer);
      stop();
    };
  }, [reloadMachines]);

  // One socket per reachable machine, opened and closed as machines come and go.
  useEffect(() => {
    const map = socketsRef.current;
    const wanted = new Set(machines.filter((m) => m.local || m.online).map((m) => m.id));
    let changed = false;
    for (const [id, socket] of map) {
      if (wanted.has(id)) continue;
      socket.close();
      map.delete(id);
      changed = true;
    }
    for (const id of wanted) {
      if (map.has(id)) continue;
      const socket = new Socket(id);
      socket.onConnectionChange = (c) => {
        setConnected((x) => ({ ...x, [id]: c }));
        if (c) {
          setEverConnected((x) => ({ ...x, [id]: true }));
          // The list was just asked for as the socket opened: no need to ask twice.
          if (Date.now() - (asked.current.get(id) ?? 0) > 2000) refresh(id);
        }
      };
      socket.on((msg) => {
        if (msg.type !== "sessions_changed") return;
        const pending = timers.current.get(id);
        if (pending) clearTimeout(pending);
        timers.current.set(id, window.setTimeout(() => refresh(id), 300));
      });
      // Messages and Keep taps saved on this device go once this socket says hello.
      attachOutbox(socket);
      attachGifs(socket);
      socket.connect();
      map.set(id, socket);
      refresh(id);
      changed = true;
    }
    if (changed) setSockets(new Map(map));
  }, [machines, refresh]);

  useEffect(() => {
    const timer = setInterval(refreshAll, 30_000);
    const map = socketsRef.current;
    return () => {
      clearInterval(timer);
      for (const socket of map.values()) socket.close();
      map.clear();
    };
  }, [refreshAll]);

  const sessions = useMemo<Row[]>(
    () =>
      machines.flatMap((m) =>
        sockets.has(m.id)
          ? (lists[m.id] ?? []).map((s) => ({ ...s, machine: m.id }))
          : m.local
            ? []
            : (lists[m.id] ?? readCache(m.id)).map((s) => ({ ...s, machine: m.id, offline: true, live: false, status: null, maybeOpenElsewhere: false })),
      ),
    [machines, sockets, lists],
  );
  const names = useMemo(() => new Map(machines.map((m) => [m.id, m.name])), [machines]);

  return { machines, reloadMachines, sockets, connected, everConnected, sessions, errors, refresh, refreshAll, names };
}

/** "#<id>" for this machine's sessions, "#<machine>/<id>" for another's. */
export function readHash(): { machine: string; id: string | null } {
  const raw = decodeURIComponent(location.hash.slice(1));
  const slash = raw.indexOf("/");
  if (slash > 0) return { machine: raw.slice(0, slash), id: raw.slice(slash + 1) || null };
  return { machine: LOCAL, id: raw || null };
}

export function writeHash(machine: string, id: string): void {
  history.replaceState(null, "", `#${machine === LOCAL ? "" : `${encodeURIComponent(machine)}/`}${id}`);
}
