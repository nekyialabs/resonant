import { useEffect, useMemo, useState } from "react";
import { LOCAL, type Socket } from "./api";
import { keepFor } from "./keep-api";

/**
 * Which machines have Keep turned on: the sidebar row, the Home/Command switch and the palette
 * offer Keep when any does, and the Keep page opens on one of them (this page's own machine
 * first). Each machine's switch is its own; settings changes come as home_changed.
 */
export function useKeepMachines(sockets: ReadonlyMap<string, Socket>): string[] {
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const ids = useMemo(() => [...sockets.keys()].sort((a, b) => (a === LOCAL ? -1 : b === LOCAL ? 1 : 0)), [sockets]);
  useEffect(() => {
    const offs = ids.map((id) => {
      const check = () =>
        void keepFor(id)
          .settings()
          .then((s) => s.on)
          .catch(() => false)
          .then((isOn) =>
            setOn((prev) => {
              if (prev.has(id) === isOn) return prev;
              const next = new Set(prev);
              if (isOn) next.add(id);
              else next.delete(id);
              return next;
            }),
          );
      check();
      return sockets.get(id)!.on((msg) => {
        if (msg.type === "home_changed" || msg.type === "keep_changed") check();
      });
    });
    return () => offs.forEach((off) => off());
  }, [ids, sockets]);
  return useMemo(() => ids.filter((id) => on.has(id)), [ids, on]);
}
