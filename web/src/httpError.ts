// What a failed request says to the person. Resonant's own routes answer with { error } in plain
// words; when there is none (Tailscale or the relay saying the machine behind it is down, or a
// status with no body), the status is put into words here instead of "Request failed (502)".

export interface RequestError extends Error {
  status?: number;
  /** The machine didn't answer: it's restarting, asleep or out of reach, and coming back is likely. */
  unreachable?: boolean;
}

/** Tailscale and the relay answer these when Resonant behind them is down. */
const GATEWAY = new Set([502, 503, 504]);

/** A status in plain words. */
export function plainStatus(status: number): string {
  if (GATEWAY.has(status)) return "Resonant isn't answering right now. It may be restarting.";
  if (status === 401) return "You're signed out. Sign in again.";
  if (status === 403) return "Resonant didn't allow that.";
  if (status === 404) return "That isn't there any more.";
  if (status === 413) return "That's too big to send.";
  if (status === 429) return "Too many tries. Wait a minute, then try again.";
  if (status >= 500) return "Something went wrong in Resonant. Settings › Diagnostics has the details.";
  return `That didn't work (error ${status}).`;
}

/** The Error to throw for a response that wasn't ok, with its status kept for callers. */
export function requestError(status: number, body: unknown): RequestError {
  const b = (body ?? {}) as { error?: unknown; unreachable?: unknown };
  const said = typeof b.error === "string" && b.error.trim() ? b.error : "";
  const err = new Error(said || plainStatus(status)) as RequestError;
  err.status = status;
  err.unreachable = b.unreachable === true || (!said && GATEWAY.has(status));
  return err;
}

/** No answer from the machine (or no network): worth waiting and trying again. */
export function isUnreachable(err: unknown): boolean {
  if (err instanceof TypeError) return true; // fetch itself failed: no connection
  if ((err as RequestError | null)?.unreachable) return true;
  return typeof navigator !== "undefined" && navigator.onLine === false;
}
