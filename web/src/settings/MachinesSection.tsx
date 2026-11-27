import { useEffect, useState } from "react";
import { Check, Copy, Pencil, Trash2, TriangleAlert } from "lucide-react";
import { api, LOCAL, type MachineInfo, type PeerInfo } from "../api";
import { useSettings } from "./sections";
import { mismatched } from "./versions";
import { forgetCache } from "../machines";

const PLATFORM: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

/** The one command that brings a machine's Clod up to date, in that machine's own shell. */
export const updateCommand = (platform?: string) =>
  platform === "win32" ? "git pull; npm ci; npm run build; pm2 restart clod" : "git pull && npm ci && npm run build && pm2 restart clod";

/** Paired machines: add one with its pairing link, rename, see which are up, forget one. */
export function MachinesSection() {
  const { machines, reloadMachines: onChanged } = useSettings();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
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
      // Its sessions shouldn't linger in the sidebar as "offline".
      forgetCache(m.id);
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

  const rename = async (m: MachineInfo, name: string) => {
    setError("");
    try {
      await api.renameMachine(m.id, name);
      setEditing(null);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const behind = mismatched(machines);
  const here = machines.find((m) => m.id === LOCAL);

  return (
    <>
      <p className="st-lead">Each machine runs its own Clod with its own sessions. This one passes your requests on to the machines paired with it, so you see them all here.</p>

      {behind.length > 0 && here && <MismatchNote here={here} others={behind} />}

      <section className="st-group">
        <ul className="st-card mv-list">
          {machines.map((m) => (
            <li key={m.id} className="mv-row">
              <span className={`conn ${m.online ? "on" : ""}`} aria-hidden="true" />
              {editing === m.id ? (
                <RenameForm machine={m} onSave={(name) => rename(m, name)} onCancel={() => setEditing(null)} />
              ) : (
                <>
                  <span className="mv-main">
                    <span className="mv-name">
                      {m.name || "This computer"}
                      {m.local && <span className="machine-tag">this one</span>}
                    </span>
                    <span className="mv-sub">
                      {m.online
                        ? [PLATFORM[m.platform ?? ""] ?? m.platform, m.local ? null : m.url, m.commit ? `Clod ${m.commit}` : null].filter(Boolean).join(" · ")
                        : `Offline: ${m.error ?? "not answering"}`}
                    </span>
                  </span>
                  {confirming === m.id ? (
                    <span className="mv-confirm">
                      <button className="btn sm danger" onClick={() => remove(m)}>
                        Forget
                      </button>
                      <button className="btn sm muted" onClick={() => setConfirming(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <span className="mv-acts">
                      <button className="btn icon sm muted" aria-label={`Rename ${m.name || "this computer"}`} title="Rename" onClick={() => setEditing(m.id)}>
                        <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      {!m.local && (
                        <button className="btn icon sm muted" aria-label={`Forget ${m.name}`} title="Forget this machine" onClick={() => setConfirming(m.id)}>
                          <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      </section>

      <form
        className="st-group mv-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <h3 className="st-group-h">Add a machine</h3>
        <ol className="mv-steps">
          <li>
            Install Clod on it. See <code>docs/machines.md</code> in the Clod folder, or run <code>scripts/install-linux.sh</code> on Ubuntu and{" "}
            <code>scripts/install-windows.ps1</code> on Windows.
          </li>
          <li>
            In its Clod folder, run <code>npm run pair</code>. It prints a pairing link that works once, for 10 minutes.
          </li>
          <li>Paste the link here.</li>
        </ol>
        <p className="small mv-warn">
          Pairing gives this machine full use of the other one: it can start sessions there, and those sessions can run commands and change
          files. Pair only machines you run yourself, and pair the other way only if you need it.
        </p>
        <div className="mv-pair">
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
        <section className="st-group">
          <h3 className="st-group-h">Machines that can reach this one</h3>
          <p className="small mv-warn">Each one can start sessions here that run commands and change files. Revoke a key you no longer use.</p>
          <ul className="st-card mv-list">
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
    </>
  );
}

function RenameForm({ machine, onSave, onCancel }: { machine: MachineInfo; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(machine.name);
  return (
    <form
      className="mv-rename"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(name.trim());
      }}
    >
      <label className="mv-main">
        <span className="sr-only">Name</span>
        <input
          className="field"
          value={name}
          maxLength={40}
          autoFocus
          placeholder={machine.local ? machine.hostname || "This computer" : "Name"}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              onCancel();
            }
          }}
        />
      </label>
      <button className="btn sm primary" disabled={!machine.local && !name.trim()}>
        Save
      </button>
      <button type="button" className="btn sm muted" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

/** Machines on a different Clod commit than this one, and how to bring them in line. */
export function MismatchNote({ here, others }: { here: MachineInfo; others: MachineInfo[] }) {
  return (
    <div className="st-warn" role="note">
      <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
      <div>
        <p>
          {others.map((m) => m.name).join(", ")} {others.length === 1 ? "runs" : "run"} a different Clod from {here.name || "this one"} (
          {[here, ...others].map((m) => `${m.name || "this one"}: ${m.commit ?? "unknown"}`).join(", ")}). A page from one may ask the other for something it
          doesn't have yet. Update whichever is older, in its Clod folder:
        </p>
        {[...new Set([here, ...others].map((m) => m.platform))].map((p) => (
          <CopyLine key={p ?? "?"} label={p === "win32" ? "Windows (PowerShell)" : "Linux and macOS"} text={updateCommand(p)} />
        ))}
      </div>
    </div>
  );
}

export function CopyLine({ label, text }: { label?: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="st-copy">
      {label && <span className="st-copy-label">{label}</span>}
      <code>{text}</code>
      <button
        className="btn icon xs muted"
        aria-label={`Copy: ${text}`}
        title="Copy"
        onClick={() =>
          navigator.clipboard
            ?.writeText(text)
            .then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            })
            .catch(() => {})
        }
      >
        {copied ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <Copy size={13} strokeWidth={1.75} aria-hidden="true" />}
      </button>
    </div>
  );
}
