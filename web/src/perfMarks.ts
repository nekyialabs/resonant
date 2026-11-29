// Named moments in the page's life, for the speed bench (test/e2e/perf.spec.ts, `npm run perf`).
// They go on the browser's own performance timeline, where the bench reads them back; nothing
// is sent anywhere, and each name is marked once per page load, so the list never grows.
//
//   clod:boot         the page's code has loaded and starts drawing
//   clod:first-frame  the first frame with Resonant in it is on screen
//   clod:ready        a session's message box is on screen with a live connection: you can type and send
//   clod:messages     the session's saved conversation is on screen
//   clod:live         the session's live state has come in (what's running, approvals waiting)
//
// And one that repeats: clod:earlier, from a "Show earlier messages" press to those messages on screen.

const marked = new Set<string>();

/** After the next frame is painted (a frame, then a task after it). */
function afterPaint(fn: () => void): void {
  if (typeof requestAnimationFrame !== "function") return fn();
  requestAnimationFrame(() => setTimeout(fn, 0));
}

/** Marks `name` now, the first time it's asked for on this page. */
export function markOnce(name: string): void {
  if (marked.has(name) || typeof performance?.mark !== "function") return;
  marked.add(name);
  performance.mark(name);
}

/** Marks `name` once the frame now being drawn is on screen, the first time it's asked for. */
export function markPainted(name: string): void {
  if (marked.has(name)) return;
  marked.add(name);
  afterPaint(() => performance.mark?.(name));
}

let earlierAt: number | null = null;

/** "Show earlier messages" was pressed. */
export function earlierStart(): void {
  earlierAt = performance.now();
}

/** The earlier messages are in: a clod:earlier measure, from the press to the frame that shows them. */
export function earlierDone(): void {
  const start = earlierAt;
  if (start === null || typeof performance?.measure !== "function") return;
  earlierAt = null;
  afterPaint(() => {
    performance.measure("clod:earlier", { start, end: performance.now() });
    // Only the newest few are kept, so a long session that keeps pressing it doesn't pile them up.
    const all = performance.getEntriesByName("clod:earlier", "measure");
    if (all.length > 20) performance.clearMeasures("clod:earlier");
  });
}
