import { useEffect, useRef, useState } from "react";
import { Bell, BellOff, BellRing, Download, Share } from "lucide-react";
import { PUSH_HINT, disablePush, enablePush, promptInstall, testPush, useInstallState, usePushState } from "../pwa";
import "../palette.css";

// A bell in the sidebar footer. It opens a small card for this device: notifications on or
// off, a test, and installing Clod as an app where the browser offers it.

export function DeviceButton() {
  const push = usePushState();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        wrap.current?.querySelector<HTMLButtonElement>(".device-btn")?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const Icon = push === "on" ? BellRing : push === "blocked" ? BellOff : Bell;
  return (
    <div className="device" ref={wrap}>
      <button
        className={`btn icon sm muted device-btn ${push === "on" ? "on" : ""}`}
        aria-label="Notifications and app"
        aria-expanded={open}
        title={push === "on" ? "Notifications are on for this device" : "Notifications and app"}
        onClick={() => setOpen(!open)}
      >
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && <DeviceCard />}
    </div>
  );
}

export function DeviceCard() {
  const push = usePushState();
  const install = useInstallState();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setNote("");
    try {
      await fn();
      if (done) setNote(done);
    } catch (err) {
      setNote((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="device-card" role="group" aria-label="This device">
      <section>
        <h3>Notifications</h3>
        <p>{PUSH_HINT[push]}</p>
        <div className="device-acts">
          {push === "off" && (
            <button className="btn sm primary" disabled={busy} onClick={() => act(enablePush)}>
              Turn on
            </button>
          )}
          {push === "on" && (
            <>
              <button className="btn sm" disabled={busy} onClick={() => act(testPush, "Sent. It should arrive in a few seconds.")}>
                Send a test
              </button>
              <button className="btn sm muted" disabled={busy} onClick={() => act(disablePush)}>
                Turn off
              </button>
            </>
          )}
        </div>
        {note && (
          <p className="device-note" role="status">
            {note}
          </p>
        )}
      </section>
      {install !== "installed" && install !== "unavailable" && (
        <section>
          <h3>Install as an app</h3>
          {install === "ready" ? (
            <>
              <p>Open Clod from your home screen or dock, in its own window.</p>
              <div className="device-acts">
                <button className="btn sm" onClick={() => act(promptInstall)}>
                  <Download size={14} strokeWidth={1.75} aria-hidden="true" />
                  Install Clod
                </button>
              </div>
            </>
          ) : (
            <p>
              In Safari, tap <Share className="inline-ic" size={13} strokeWidth={1.75} aria-label="Share" /> Share, then <b>Add to Home Screen</b>.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
