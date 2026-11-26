import { useEffect, useState } from "react";
import { Cloud, KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { addPasskey, cancelled, listPasskeys, passkeysPossible, removePasskey, renamePasskey, type PasskeyInfo } from "../passkeys";
import { ago } from "../time";
import { ListSkeleton } from "../components/ui/Skeleton";

/**
 * Settings › General: passkeys for signing in to this Clod with Face ID, Touch ID, Windows
 * Hello or a password manager. The password still works on its own.
 */
export function PasskeysGroup() {
  const [list, setList] = useState<PasskeyInfo[] | null>(null);
  const [host, setHost] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const possible = passkeysPossible();

  useEffect(() => {
    listPasskeys()
      .then((r) => {
        setList(r.passkeys);
        setHost(r.host);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  const act = async (fn: () => Promise<PasskeyInfo[]>, done?: string) => {
    setError("");
    setNote("");
    try {
      setList(await fn());
      if (done) setNote(done);
    } catch (err) {
      if (!cancelled(err)) setError((err as Error).message);
    }
  };

  const add = async () => {
    setBusy(true);
    await act(addPasskey, "Added. Next time, choose “Sign in with a passkey”.");
    setBusy(false);
  };

  const here = list?.filter((p) => p.host === host) ?? [];
  const elsewhere = list?.filter((p) => p.host !== host) ?? [];
  const rows = [...here, ...elsewhere];

  return (
    <section className="st-group">
      <h3 className="st-group-h">Passkeys</h3>
      <p className="st-lead">
        Sign in with Face ID, Touch ID, Windows Hello or your password manager instead of typing the password. The password keeps working too. A passkey only works at the address it was made at
        {host ? (
          <>
            {" "}
            (this one is <code>{host}</code>)
          </>
        ) : null}
        .
      </p>
      <ul className="st-card mv-list dev-list" aria-busy={!list}>
        {list === null && !error && (
          <li className="dev-empty">
            <ListSkeleton label="Loading passkeys" rows={1} />
          </li>
        )}
        {list?.length === 0 && <li className="dev-empty">No passkeys yet.</li>}
        {rows.map((p) => (
          <li key={p.id} className="mv-row dev-item">
            <span className="dev-ic" aria-hidden="true">
              <KeyRound size={16} strokeWidth={1.75} />
            </span>
            {editing === p.id ? (
              <form
                className="mv-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get("name") ?? "");
                  setEditing(null);
                  void act(() => renamePasskey(p.id, name));
                }}
              >
                <label className="mv-main">
                  <span className="sr-only">Name</span>
                  <input
                    className="field"
                    name="name"
                    defaultValue={p.name}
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
                    <span>{p.name}</span>
                    {p.synced && (
                      <span className="machine-tag" title="Synced: it works on your other devices signed in to the same account">
                        <Cloud size={10} strokeWidth={2} aria-hidden="true" /> synced
                      </span>
                    )}
                  </span>
                  <span className="mv-sub dev-meta">
                    {p.host !== host ? `For ${p.host} · ` : ""}
                    {p.lastUsedAt ? `last used ${ago(p.lastUsedAt)}` : `added ${ago(p.createdAt)}, not used yet`}
                  </span>
                </span>
                {confirming === p.id ? (
                  <span className="mv-confirm">
                    <button
                      className="btn sm danger"
                      onClick={() => {
                        setConfirming(null);
                        void act(() => removePasskey(p.id), `Removed ${p.name}. Also delete it from the device or password manager that holds it.`);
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
                    <button className="btn icon sm muted" aria-label={`Rename ${p.name}`} title="Rename" onClick={() => setEditing(p.id)}>
                      <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button className="btn icon sm muted" aria-label={`Remove ${p.name}`} title="Remove: it can't sign in any more" onClick={() => setConfirming(p.id)}>
                      <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="st-acts">
        <button className="btn" disabled={!possible || busy} data-busy={busy || undefined} onClick={() => void add()}>
          <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
          Add a passkey
        </button>
      </div>
      {!possible && <p className="st-note">This page isn't at a secure address, so it can't make passkeys. Open Clod at its https (Tailscale) address.</p>}
      {error && <p className="error small">{error}</p>}
      {note && (
        <p className="small mv-note" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
