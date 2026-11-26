import { useEffect } from "react";
import type { Socket } from "./api";

// Tells the server you're here, so watchers can tell when you've been away.
// A key, a click, a tap, or the tab coming back into view counts; at most once a minute.

const EVERY_MS = 60_000;

export function usePresence(socket: Socket): void {
  useEffect(() => {
    let last = 0;
    const seen = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - last < EVERY_MS) return;
      last = now;
      socket.send({ type: "presence" });
    };
    seen();
    const events = ["pointerdown", "keydown", "focus"] as const;
    for (const e of events) window.addEventListener(e, seen, { passive: true });
    document.addEventListener("visibilitychange", seen);
    return () => {
      for (const e of events) window.removeEventListener(e, seen);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [socket]);
}
