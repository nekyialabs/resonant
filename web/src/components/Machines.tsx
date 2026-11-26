import { useEffect, useState } from "react";
import { Server, Trash2 } from "lucide-react";
import { api, type MachineInfo, type PeerInfo } from "../api";
import { MenuButton } from "./MenuButton";

const PLATFORM: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

/** Top of the sidebar: show every machine's sessions, or one machine's. */
export function MachineSwitch({ machines, value, onChange }: { machines: MachineInfo[]; value: string; onChange: (id: string) => void }) {
  return (
    <label className="sb-machine">
      <Server size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">Machine</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="all">All machines</option>
        {machines.map((m) => (
          <option key={m.id} value={m.id} disabled={!m.online}>
            {m.name || "This computer"}
            {m.online ? "" : " (offline)"}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Paired machines: add one with its pairing link, see which are up, forget one. */
export function MachinesView({ machines, onChanged, onMenu }: { machines: MachineInfo[]; onChanged: () => Promise<void> | void; onMenu: () => void }) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [peers, setPeers] = useState<PeerInfo[] | null>(null);

  const loadPeers = () =>
    api
      .peers()
      .then((r) => setPeers(r.peers))
      .catch(() => setPeers([]));
  useEffect(() => {
    void loadPeers();
    void onChanged();
  }, []);

  const add = async () => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const { machine } = await api.addMachine(link);
      setLink("");
      setNote(machine.online ? `Paired with ${machine.name}.` : `Paired with ${machine.name}, but it isn't answering yet: ${machine.error ?? "unknown reason"}.`);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (m: MachineInfo) => {
    setConfirming(null);
    setError("");
    try {
      const r = await api.removeMachine(m.id);
      setNote(
        r.revoked
          ? `Forgot ${m.name}. Its key no longer works.`
          : `Forgot ${m.name}. It didn't answer, so run \`npm run pair -- list\` and \`revoke\` there to cancel its key.`,
      );
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="convo">
      <header className="topbar">
        <MenuButton onClick={onMenu} />
        <div className="crumb">
          <h1 className="crumb-title">Machines</h1>
        </div>
      </header>
      <div className="scroll">
        <div className="column machines-view">
          <p className="mv-lead">
            Each machine runs its own Clod with its own sessions. This one passes your requests on to the machines paired with it, so you see them all here.
          </p>

          <ul className="mv-list">
            {machines.map((m) => (
              <li key={m.id} className="mv-row">
                <span className={`conn ${m.online ? "on" : ""}`} aria-hidden="true" />
                <span className="mv-main">
                  <span className="mv-name">
                    {m.name || "This computer"}
                    {m.local && <span className="machine-tag">this one</span>}
                  </span>
                  <span className="mv-sub">
                    {m.online
                      ? [PLATFORM[m.platform ?? ""] ?? m.platform, m.local ? null : m.url].filter(Boolean).join(" · ")
                      : `Offline: ${m.error ?? "not answering"}`}
                  </span>
                </span>
                {!m.local &&
                  (confirming === m.id ? (
                    <span className="mv-confirm">
                      <button className="btn sm danger" onClick={() => remove(m)}>
                        Forget
                      </button>
                      <button className="btn sm muted" onClick={() => setConfirming(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button className="btn icon sm muted" aria-label={`Forget ${m.name}`} title="Forget this machine" onClick={() => setConfirming(m.id)}>
                      <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  ))}
              </li>
            ))}
          </ul>

          <form
            className="mv-add"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <h2 className="uv-h">Add a machine</h2>
            <ol className="mv-steps">
              <li>
                Install Clod on it. See <code>docs/machines.md</code> in the Clod folder, or run <code>scripts/install-linux.sh</code> on Ubuntu.
              </li>
              <li>
                In its Clod folder, run <code>npm run pair</code>. It prints a pairing link that works once, for 10 minutes.
              </li>
              <li>Paste the link here.</li>
            </ol>
            <label>
              <span className="sr-only">Pairing link</span>
              <input
                className="field mono"
                placeholder="https://vps.your-tailnet.ts.net/#pair=K7QX-M2PD"
                value={link}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setLink(e.target.value)}
              />
            </label>
            <div className="actions">
              <button className="btn primary" disabled={busy || !link.trim()}>
                {busy ? "Pairing…" : "Pair"}
              </button>
            </div>
            {error && <p className="error small">{error}</p>}
            {note && (
              <p className="small mv-note" role="status">
                {note}
              </p>
            )}
          </form>

          {peers && peers.length > 0 && (
            <section className="mv-peers">
              <h2 className="uv-h">Machines that can reach this one</h2>
              <ul className="mv-list">
                {peers.map((p) => (
                  <li key={p.id} className="mv-row">
                    <span className="mv-main">
                      <span className="mv-name">{p.name}</span>
                      <span className="mv-sub">
                        Paired {new Date(p.createdAt).toLocaleDateString()} · last used {p.lastUsedAt ? new Date(p.lastUsedAt).toLocaleString() : "never"}
                      </span>
                    </span>
                    <button
                      className="btn sm muted"
                      title="Revoke its key"
                      onClick={() =>
                        api
                          .revokePeer(p.id)
                          .then(loadPeers)
                          .catch((err) => setError(err.message))
                      }
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
