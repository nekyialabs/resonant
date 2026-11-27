import { useEffect, useRef, useState } from "react";
import { Bell, BellOff, BellRing, Download, Share } from "lucide-react";
import { PUSH_HINT, disablePush, enablePush, getPushPrefs, isIOS, promptInstall, savePushPrefs, testPush, useInstallState, usePushState, type PushPrefs } from "../pwa";
import "../palette.css";
import { useAgentName, withAgent } from "../agent";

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
  const agent = useAgentName();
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
        <p>{withAgent(PUSH_HINT[push], agent)}</p>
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
      {push === "on" && <NotifyPrefs />}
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

const EVENTS: { key: "approval" | "done" | "failed"; label: string; hint?: string }[] = [
  { key: "approval", label: "Claude needs approval", hint: isIOS ? undefined : "Allow and Deny right on the notification" },
  { key: "done", label: "Claude replied" },
  { key: "failed", label: "A turn stopped or failed" },
];

/** Which events this device hears about, and its quiet hours. Saved on the server per device. */
function NotifyPrefs() {
  const agent = useAgentName();
  const [prefs, setPrefs] = useState<PushPrefs | null>(null);
  const [note, setNote] = useState("");
  const timer = useRef<number | null>(null);

  useEffect(() => {
    getPushPrefs()
      .then(setPrefs)
      .catch((err) => setNote((err as Error).message));
  }, []);

  const change = (next: PushPrefs, wait = 0) => {
    setPrefs(next);
    setNote("");
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      savePushPrefs(next)
        .then(() => setNote("Saved"))
        .catch((err) => setNote((err as Error).message));
    }, wait);
  };

  if (!prefs) {
    return note ? (
      <section>
        <p className="device-note">{note}</p>
      </section>
    ) : null;
  }
  return (
    <>
      <section className="device-prefs">
        <h3>Tell me when</h3>
        {EVENTS.map((e) => (
          <label className="device-check" key={e.key}>
            <input type="checkbox" checked={prefs[e.key]} onChange={(ev) => change({ ...prefs, [e.key]: ev.target.checked })} />
            <span>
              {withAgent(e.label, agent)}
              {e.hint && <small>{e.hint}</small>}
            </span>
          </label>
        ))}
      </section>
      <section className="device-prefs">
        <label className="device-check">
          <input type="checkbox" checked={prefs.quiet.on} onChange={(ev) => change({ ...prefs, quiet: { ...prefs.quiet, on: ev.target.checked } })} />
          <span>
            Quiet hours
            <small>Notifications still arrive, without sound or vibration.</small>
          </span>
        </label>
        <div className="device-times" aria-disabled={!prefs.quiet.on}>
          <label>
            From
            <input
              className="field"
              type="time"
              value={prefs.quiet.from}
              disabled={!prefs.quiet.on}
              onChange={(ev) => ev.target.value && change({ ...prefs, quiet: { ...prefs.quiet, from: ev.target.value } }, 500)}
            />
          </label>
          <label>
            to
            <input
              className="field"
              type="time"
              value={prefs.quiet.to}
              disabled={!prefs.quiet.on}
              onChange={(ev) => ev.target.value && change({ ...prefs, quiet: { ...prefs.quiet, to: ev.target.value } }, 500)}
            />
          </label>
        </div>
        {note && (
          <p className="device-note" role="status">
            {note}
          </p>
        )}
      </section>
    </>
  );
}
