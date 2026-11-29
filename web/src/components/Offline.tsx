import { useEffect, useState } from "react";
import { BookMarked, MessageSquare, RotateCw, WifiOff } from "lucide-react";
import { isStandalone } from "../pwa";
import { copyTime, listKeepCopies, listSessionCopies } from "../copies";
import { folderName } from "../folders";
import { OfflineReader, type Reading } from "./OfflineReader";
import "../palette.css";
import "../outbox.css";

// Shown at start-up when the server can't be reached at all, instead of the sign-in page.
// It tries again by itself every few seconds, and at once when the device is back online.
// Meanwhile the conversations opened lately, and today's Keep, can be read from this device's
// copies (copies.ts), and a message written there waits on the device until Resonant is back.

export function Offline({ onRetry }: { onRetry: () => Promise<unknown> }) {
  const [reading, setReading] = useState<Reading | null>(null);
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
  if (reading) return <OfflineReader reading={reading} onBack={() => setReading(null)} />;
  return (
    <main className="offline">
      <div className="offline-card">
        <span className="orb big offline-orb" aria-hidden="true" />
        <h1>Can't reach Resonant</h1>
        {deviceOffline ? (
          <p>This {isStandalone() ? "phone" : "device"} is offline. Resonant will reconnect as soon as it's back.</p>
        ) : (
          <>
            <p>The computer that runs Resonant didn't answer.</p>
            <ul>
              <li>Check that Tailscale is on, here and on that computer.</li>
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
          {trying ? "Trying again now…" : "Trying again every few seconds."}
        </p>
        <WhileYouWait onOpen={setReading} />
      </div>
    </main>
  );
}

/** What this device has copies of, to read while Resonant can't be reached. */
function WhileYouWait({ onOpen }: { onOpen: (r: Reading) => void }) {
  const [list, setList] = useState<Reading[] | null>(null);
  useEffect(() => {
    let gone = false;
    void Promise.all([listKeepCopies(), listSessionCopies()]).then(([keep, sessions]) => {
      if (gone) return;
      setList([
        ...keep.map((k): Reading => ({ kind: "keep", machine: k.machine, at: k.at })),
        ...sessions.slice(0, 8).map((x): Reading => ({ kind: "session", ...x })),
      ]);
    });
    return () => void (gone = true);
  }, []);
  if (!list?.length) return null;
  return (
    <section className="offline-read" aria-labelledby="offline-read-h">
      <h2 id="offline-read-h">While you wait</h2>
      <p>Saved on this device the last time you looked. Anything you send from here waits until Resonant is back.</p>
      <ul>
        {list.map((r) => (
          <li key={r.kind === "keep" ? `keep:${r.machine}` : `${r.machine}/${r.sessionId}`}>
            <button type="button" onClick={() => onOpen(r)}>
              {r.kind === "keep" ? <BookMarked size={15} strokeWidth={1.75} aria-hidden="true" /> : <MessageSquare size={15} strokeWidth={1.75} aria-hidden="true" />}
              <span className="or-what">
                <span className="or-title">{r.kind === "keep" ? "Today in Keep" : r.title || "Untitled session"}</span>
                {r.kind === "session" && r.cwd && <span className="or-where">{folderName(r.cwd)}</span>}
              </span>
              <span className="or-when">{copyTime(r.at)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
