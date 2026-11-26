import { useState } from "react";
import { api, LOCAL } from "../api";
import { useSettings } from "./sections";
import { MinutesField, SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { useMachineSettings } from "./useMachineSettings";
import { PasskeysGroup } from "./Passkeys";

/** How a machine's Clod behaves, and this machine's password and passkeys. */
export function GeneralSection() {
  const { machine, machines } = useSettings();
  const { settings, error, saved, save } = useMachineSettings(machine);
  const name = machines.find((m) => m.id === machine)?.name || "this machine";

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title="Close idle sessions after"
          hint="A session open in Clod keeps its Claude Code process running between messages. It closes after this long with nothing happening, and picks up again from where it was."
        >
          <MinutesField label="Idle minutes" value={settings?.idleCloseMinutes} max={24 * 60} onSave={(n) => save({ idleCloseMinutes: n })} />
        </SettingsRow>
        <SettingsRow
          title="Treat as open in a terminal for"
          hint="A session changed this recently by something else may still be open in a terminal or tmux, so Clod offers to continue it in a fork instead."
        >
          <MinutesField label="Minutes" value={settings?.liveWindowMinutes} max={120} onSave={(n) => save({ liveWindowMinutes: n })} />
        </SettingsRow>
        <SettingsRow
          title="Time zone"
          hint={
            <>
              Routines, timers and watchers on {name} follow it. Set <code>CLOD_TIMEZONE</code> in that machine's <code>.env</code> to change it.
            </>
          }
        >
          <span className="st-value">{settings?.timeZone ?? "…"}</span>
        </SettingsRow>
      </SettingsGroup>
      <SavedNote saved={saved} error={error} />
      {machine === LOCAL ? (
        <>
          <PasswordForm />
          <PasskeysGroup />
        </>
      ) : (
        <p className="st-note">To change {name}'s password, open its own Clod. Paired machines can't change each other's.</p>
      )}
    </>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const mismatch = again.length > 0 && next !== again;

  return (
    <form
      className="st-group"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setNote(null);
        try {
          await api.changePassword(current, next);
          setCurrent("");
          setNext("");
          setAgain("");
          setNote({ ok: true, text: "Changed. Devices that are signed in stay signed in." });
        } catch (err) {
          setNote({ ok: false, text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="st-group-h">Password</h3>
      <div className="st-card st-form">
        <label>
          <span>Current password</span>
          <input className="field" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label>
          <span>New password</span>
          <input className="field" type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label>
          <span>New password again</span>
          <input className="field" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
        <div className="st-form-acts">
          <span className={note && !note.ok ? "error small" : "st-note"} role="status">
            {mismatch ? "The new passwords don't match." : (note?.text ?? "At least 8 characters. It's saved in this machine's .env.")}
          </span>
          <button className="btn sm primary" disabled={busy || !current || next.length < 8 || next !== again}>
            {busy ? "Changing…" : "Change password"}
          </button>
        </div>
      </div>
    </form>
  );
}
