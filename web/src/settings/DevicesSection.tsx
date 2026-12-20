import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Pencil, QrCode, Smartphone, Trash2 } from "lucide-react";
import { encode } from "uqr";
import { cancelPairing, listDevices, newPairing, renameDevice, revokeDevice, type DeviceInfo, type DevicePairing } from "../devicesApi";
import { ago } from "../time";
import { ListSkeleton } from "../components/ui/Skeleton";
import "./devices.css";

/**
 * Settings › Devices: connect the Resonant iPhone app with a QR code, and see, rename or revoke
 * the iPhones that hold a key. Nothing to type: the code carries this machine's address and a
 * one-time code, and the app trades it for its own key.
 */
export function DevicesSection() {
  const [list, setList] = useState<DeviceInfo[] | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [pairing, setPairing] = useState<DevicePairing | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    listDevices()
      .then(setList)
      .catch((err: Error) => setError(err.message));
  }, []);

  const act = async (fn: () => Promise<DeviceInfo[]>, done?: string) => {
    setError("");
    setNote("");
    try {
      setList(await fn());
      if (done) setNote(done);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const showCode = async () => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      setPairing(await newPairing());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const closeCode = () => {
    if (pairing) void cancelPairing(pairing.code).catch(() => {});
    setPairing(null);
  };

  return (
    <>
      <p className="st-lead">Connect the Resonant app on your iPhone. Each iPhone gets its own key, which works until you revoke it here.</p>

      <section className="st-group">
        <ul className="st-card mv-list dev-list dv-list" aria-busy={!list}>
          {list === null && !error && (
            <li className="dev-empty">
              <ListSkeleton label="Loading devices" rows={1} />
            </li>
          )}
          {list?.length === 0 && <li className="dev-empty">No iPhones connected yet.</li>}
          {list?.map((d) => (
            <li key={d.id} className="mv-row dev-item">
              <span className="dev-ic" aria-hidden="true">
                <Smartphone size={16} strokeWidth={1.75} />
              </span>
              {editing === d.id ? (
                <form
                  className="mv-rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = String(new FormData(e.currentTarget).get("name") ?? "");
                    setEditing(null);
                    void act(() => renameDevice(d.id, name));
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
                    </span>
                    <span className="mv-sub dev-meta">
                      Connected {new Date(d.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })} ·{" "}
                      {d.lastUsedAt ? `last used ${ago(d.lastUsedAt)}` : "not used yet"}
                    </span>
                  </span>
                  {confirming === d.id ? (
                    <span className="mv-confirm">
                      <button
                        className="btn sm danger"
                        onClick={() => {
                          setConfirming(null);
                          void act(() => revokeDevice(d.id), `Revoked ${d.name}. It's signed out and can't get back in without a new code.`);
                        }}
                      >
                        Revoke
                      </button>
                      <button className="btn sm muted" onClick={() => setConfirming(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <span className="mv-acts">
                      <button className="btn icon sm muted" aria-label={`Rename ${d.name}`} title="Rename" onClick={() => setEditing(d.id)}>
                        <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button
                        className="btn icon sm muted"
                        aria-label={`Revoke ${d.name}`}
                        title="Revoke: it's signed out at once"
                        onClick={() => setConfirming(d.id)}
                      >
                        <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>

        {pairing ? (
          <PairingCard
            pairing={pairing}
            known={list ?? []}
            onPaired={(device) => {
              setPairing(null);
              setList((l) => [...(l ?? []).filter((d) => d.id !== device.id), device]);
              setNote(`Connected ${device.name}.`);
            }}
            onNewCode={() => void showCode()}
            onClose={closeCode}
          />
        ) : (
          <div className="st-acts">
            <button className="btn" disabled={busy} data-busy={busy || undefined} onClick={() => void showCode()}>
              <QrCode size={15} strokeWidth={1.75} aria-hidden="true" />
              Add iPhone app
            </button>
          </div>
        )}

        {error && <p className="error small">{error}</p>}
        {note && (
          <p className="small mv-note dv-done" role="status">
            <Check size={14} strokeWidth={2} aria-hidden="true" />
            {note}
          </p>
        )}
        <p className="st-note">A connected iPhone can do anything you can here, on every machine. Changing the password disconnects them all.</p>
      </section>
    </>
  );
}

/** The QR code, the steps beside it, and a countdown. Watches for the phone to arrive. */
function PairingCard({
  pairing,
  known,
  onPaired,
  onNewCode,
  onClose,
}: {
  pairing: DevicePairing;
  known: DeviceInfo[];
  onPaired: (device: DeviceInfo) => void;
  onNewCode: () => void;
  onClose: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  const left = Math.max(0, pairing.expiresAt - now);
  const expired = left === 0;
  const before = useRef(new Set(known.map((d) => d.id)));
  const paired = useRef(onPaired);
  paired.current = onPaired;

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // The phone trades the code on its own; look for a new device every couple of seconds.
  useEffect(() => {
    if (expired) return;
    const t = window.setInterval(() => {
      listDevices()
        .then((devices) => {
          const fresh = devices.find((d) => !before.current.has(d.id));
          if (fresh) paired.current(fresh);
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(t);
  }, [expired, pairing.code]);

  const minutes = Math.floor(left / 60000);
  const seconds = Math.floor((left % 60000) / 1000);

  return (
    <div className="st-card dv-pair" role="group" aria-label="Connect an iPhone">
      <div className={`dv-qr${expired ? " gone" : ""}`}>
        <QrImage text={pairing.link} label={expired ? "Expired code" : "QR code for the Resonant iPhone app"} />
      </div>
      <div className="dv-steps">
        <h4 className="dv-h">Scan with your iPhone</h4>
        <ol className="mv-steps">
          <li>Open the Camera, or Connect in the Resonant app.</li>
          <li>Point it at the code and tap the link that appears.</li>
        </ol>
        <p className="st-note">
          It will connect to <code>{pairing.server}</code>.
        </p>
        <p className="dv-time small" aria-live="polite">
          {expired ? "This code has expired." : `Works once, for ${minutes}:${String(seconds).padStart(2, "0")} more.`}
        </p>
        <div className="dv-acts">
          {expired && (
            <button className="btn sm primary" onClick={onNewCode}>
              Show a new code
            </button>
          )}
          <button className="btn sm muted" onClick={onClose}>
            {expired ? "Close" : "Cancel"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A QR code as one SVG path, black on white so every camera reads it, in light and dark. */
function QrImage({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = encode(text, { ecc: "M", border: 2 });
    let d = "";
    qr.data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x},${y}h1v1h-1z`)));
    return { size: qr.size, path: d };
  }, [text]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
