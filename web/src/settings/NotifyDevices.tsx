import { useCallback, useEffect, useState } from "react";
import { BellRing, Laptop, Monitor, Pencil, Smartphone, Trash2 } from "lucide-react";
import { listPushDevices, removePushDevice, renamePushDevice, testPushDevice, usePushState, type PushDevice } from "../pwa";
import { ago } from "../time";
import { ListSkeleton } from "../components/ui/Skeleton";

const ICON = (d: PushDevice) => (/iPhone|Android/.test(d.device) ? Smartphone : d.device === "Mac" ? Laptop : Monitor);

/** Which events a device hears about, in a few words. */
function events(d: PushDevice): string {
  const on = [d.prefs.approval && "approvals", d.prefs.done && "replies", d.prefs.failed && "stops"].filter(Boolean) as string[];
  const what = on.length === 3 ? "Everything" : on.length ? on.join(", ").replace(/^./, (c) => c.toUpperCase()) : "Nothing (all events off)";
  return d.prefs.quiet.on ? `${what}, quiet ${d.prefs.quiet.from} to ${d.prefs.quiet.to}` : what;
}

/**
 * Settings › Notifications: every phone and browser that gets Clod's notifications, not
 * just this one. Each can be renamed, sent a test, or removed (an old phone, a browser you
 * no longer use).
 */
export function NotifyDevices() {
  const push = usePushState();
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(
    () =>
      listPushDevices()
        .then(setDevices)
        .catch((err: Error) => setError(err.message)),
    [],
  );
  // Again when this browser turns notifications on or off.
  useEffect(() => {
    if (push !== "checking") void load();
  }, [push, load]);

  const act = async (fn: () => Promise<PushDevice[] | void>, done?: string) => {
    setError("");
    setNote("");
    try {
      const next = await fn();
      if (next) setDevices(next);
      if (done) setNote(done);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="st-group">
      <h3 className="st-group-h">Devices that get notifications</h3>
      <ul className="st-card mv-list dev-list" aria-busy={!devices}>
        {devices === null && !error && (
          <li className="dev-empty">
            <ListSkeleton label="Loading devices" rows={2} />
          </li>
        )}
        {devices?.length === 0 && <li className="dev-empty">No devices yet. Turn notifications on above, on each phone or computer you want them on.</li>}
        {devices?.map((d) => {
          const Icon = ICON(d);
          return (
            <li key={d.id} className="mv-row dev-item">
              <span className="dev-ic" aria-hidden="true">
                <Icon size={16} strokeWidth={1.75} />
              </span>
              {editing === d.id ? (
                <form
                  className="mv-rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = String(new FormData(e.currentTarget).get("name") ?? "");
                    setEditing(null);
                    void act(() => renamePushDevice(d.id, name));
                  }}
                >
                  <label className="mv-main">
                    <span className="sr-only">Name</span>
                    <input
                      className="field"
                      name="name"
                      defaultValue={d.name}
                      maxLength={60}
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditing(null);
                        }
                      }}
                    />
                  </label>
                  <button className="btn sm primary">Save</button>
                  <button type="button" className="btn sm muted" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <span className="mv-main dev-main">
                    <span className="mv-name dev-name">
                      <span>{d.name}</span>
                      {d.current && <span className="dev-this">This device</span>}
                    </span>
                    <span className="mv-sub dev-meta">
                      {events(d)} · {d.lastSentAt ? `last sent ${ago(d.lastSentAt)}` : `added ${ago(d.addedAt)}`}
                    </span>
                  </span>
                  {confirming === d.id ? (
                    <span className="mv-confirm">
                      <button
                        className="btn sm danger"
                        onClick={() => {
                          setConfirming(null);
                          void act(() => removePushDevice(d), `${d.name} won't get notifications any more.`);
                        }}
                      >
                        Remove
                      </button>
                      <button className="btn sm muted" onClick={() => setConfirming(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <span className="mv-acts">
                      <button
                        className="btn icon sm muted"
                        aria-label={`Send a test to ${d.name}`}
                        title="Send a test"
                        onClick={() => void act(() => testPushDevice(d.id).then(load), `Sent to ${d.name}. It should arrive in a few seconds.`)}
                      >
                        <BellRing size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button className="btn icon sm muted" aria-label={`Rename ${d.name}`} title="Rename" onClick={() => setEditing(d.id)}>
                        <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button className="btn icon sm muted" aria-label={`Remove ${d.name}`} title="Stop notifications to this device" onClick={() => setConfirming(d.id)}>
                        <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </span>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="error small">{error}</p>}
      {note && (
        <p className="small mv-note" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
