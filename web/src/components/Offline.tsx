import { useEffect, useState } from "react";
import { RotateCw, WifiOff } from "lucide-react";
import { isStandalone } from "../pwa";
import "../palette.css";

// Shown at start-up when the server can't be reached at all, instead of the sign-in page.
// It tries again by itself every few seconds, and at once when the device is back online.

export function Offline({ onRetry }: { onRetry: () => Promise<unknown> }) {
  const [trying, setTrying] = useState(false);
  const [tries, setTries] = useState(0);

  const retry = async () => {
    setTrying(true);
    try {
      await onRetry();
    } finally {
      setTrying(false);
      setTries((n) => n + 1);
    }
  };

  useEffect(() => {
    // Back off gently: 5 s, then 10, then every 30.
    const wait = tries < 3 ? 5_000 : tries < 6 ? 10_000 : 30_000;
    const timer = window.setTimeout(() => void retry(), wait);
    const onOnline = () => void retry();
    const onVisible = () => document.visibilityState === "visible" && void retry();
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tries]);

  const deviceOffline = !navigator.onLine;
  return (
    <main className="offline">
      <div className="offline-card">
        <span className="orb big offline-orb" aria-hidden="true" />
        <h1>Can't reach Clod</h1>
        {deviceOffline ? (
          <p>This {isStandalone() ? "phone" : "device"} is offline. Clod will reconnect as soon as it's back.</p>
        ) : (
          <>
            <p>The computer that runs Clod didn't answer. It may be asleep or restarting, or Tailscale may be off here or there.</p>
            <ul>
              <li>Check that Tailscale is on, on this device.</li>
              <li>Wake the computer, or wait a minute if it's restarting.</li>
            </ul>
          </>
        )}
        <div className="offline-acts">
          <button className="btn primary" onClick={() => void retry()} disabled={trying}>
            <RotateCw size={14} strokeWidth={1.75} aria-hidden="true" className={trying ? "spin" : ""} />
            {trying ? "Trying…" : "Try again"}
          </button>
        </div>
        <p className="offline-note" role="status">
          <WifiOff size={13} strokeWidth={1.75} aria-hidden="true" />
          {trying ? "Trying again now…" : "Trying again by itself every few seconds."}
        </p>
      </div>
    </main>
  );
}
