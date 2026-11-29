import { useEffect, useState, type RefObject } from "react";

/**
 * Scrolls the conversation to one message (a search hit) once its history has loaded,
 * and flashes it so the eye finds it. Messages carry their saved uuid as data-uuid.
 * Returns the uuid being shown (so a folded work group can open) and a note when
 * the message isn't on the page.
 */
export function useJumpTo(
  scroller: RefObject<HTMLDivElement | null>,
  stick: RefObject<boolean>,
  focus: { uuid: string; at: number } | null,
  loading: boolean,
  olderCount: number,
  /** Load the rest of the history; the jump is tried again once it's in. */
  loadRest?: () => void,
) {
  const [uuid, setUuid] = useState<string | null>(null);
  const [missed, setMissed] = useState("");

  useEffect(() => {
    if (!focus || loading) return;
    setUuid(focus.uuid);
    setMissed("");
    stick.current = false;
    let tries = 0;
    let frame = 0;
    let timer = 0;
    // A folded work group opens on the next render, so look again for a few frames.
    const find = () => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-uuid="${CSS.escape(focus.uuid)}"]`);
      if (el) {
        // Jump rather than glide: a smooth scroll starts near the bottom, where the
        // stick-to-bottom check would pull the view back down.
        el.scrollIntoView({ block: "center" });
        stick.current = false;
        el.classList.remove("found");
        void el.offsetWidth; // restart the flash when the same hit is opened again
        el.classList.add("found");
        timer = window.setTimeout(() => {
          el.classList.remove("found");
          setUuid(null);
        }, 2400);
        return;
      }
      if (++tries < 12) {
        frame = requestAnimationFrame(find);
        return;
      }
      // Further back than what's loaded: load the rest, and this runs again once it's in.
      if (olderCount > 0 && loadRest) {
        loadRest();
        return;
      }
      // Show the top of what's loaded, where the note sits beside "Show earlier messages".
      setUuid(null);
      if (scroller.current) scroller.current.scrollTop = 0;
      setMissed(
        olderCount > 0
          ? "That message is further back than the history loaded here."
          : "Couldn't find that message on the page. It may be one Resonant doesn't show.",
      );
    };
    frame = requestAnimationFrame(find);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    // olderCount is only read for the note, and is settled once loading is false.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, loading]);

  return { uuid, missed };
}
