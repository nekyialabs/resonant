// Errors on the page go to the server's log too (Settings › Diagnostics), so a part that
// crashed on a phone can be looked at on the desk. Each distinct error is sent once a page
// load, at most 20 of them, and never more than one every few seconds for the same thing.

const sent = new Map<string, number>();
let count = 0;

export function reportError(where: string, err: unknown, extra?: string): void {
  const e = err instanceof Error ? err : new Error(typeof err === "string" ? err : safeText(err));
  const message = e.message || String(err);
  const key = `${where}|${message}`;
  const last = sent.get(key);
  if (last !== undefined || count >= 20) return;
  sent.set(key, Date.now());
  count++;
  const stack = [e.stack, extra].filter(Boolean).join("\n").slice(0, 4000);
  // Through fetch so it isn't held up by a socket that may be the thing that broke.
  void fetch("/api/client-errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ where, message, stack, url: location.pathname + location.hash, agent: navigator.userAgent }),
    keepalive: true,
  }).catch(() => {});
}

function safeText(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

// Noise browsers raise that isn't Resonant's to fix.
const IGNORE = /ResizeObserver loop|Script error\.?$|^Load failed$|NetworkError|Failed to fetch|AbortError|The user aborted/i;

/** Errors nothing caught, and promises that failed with nobody listening. */
export function installErrorReporting(): void {
  window.addEventListener("error", (e) => {
    const message = e.error instanceof Error ? e.error.message : e.message;
    if (!message || IGNORE.test(message)) return;
    // Only Resonant's own code: an extension's script has a different address.
    if (e.filename && !e.filename.startsWith(location.origin)) return;
    reportError("the page", e.error ?? message);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    const message = r instanceof Error ? r.message : String(r ?? "");
    if (!message || IGNORE.test(message) || (r instanceof Error && r.name === "AbortError")) return;
    reportError("a background task on the page", r);
  });
}
