import { useEffect, useState } from "react";
import type { Socket } from "./api";
import { keepApi } from "./keep-api";

/**
 * Whether Keep is on on this page's own machine: the sidebar row, the Home/Command switch and
 * the palette only offer Keep when it is. Settings changes come as home_changed.
 */
export function useKeepOn(socket: Socket | undefined): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!socket) return;
    const check = () =>
      void keepApi
        .settings()
        .then((s) => setOn(s.on))
        .catch(() => setOn(false));
    check();
    return socket.on((msg) => {
      if (msg.type === "home_changed" || msg.type === "keep_changed") check();
    });
  }, [socket]);
  return on;
}
