import { useCallback, useEffect, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { apiFor, type TerminalState } from "../api";
import { useAgentName } from "../agent";
import { comboKeys, SHORTCUTS } from "../shortcuts";
import { Select } from "../components/ui/Select";
import { ago } from "../time";
import { Switch } from "./ext";
import { useSettings } from "./sections";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";

/**
 * The side panel's Terminal on one machine: on or off, whether paired machines may open shells
 * there, which shell, and the shells open now. Only someone signed in to a machine's own Clod
 * can switch its shells on; through a paired machine they can only be switched off.
 */
export function TerminalSection() {
  const { machine, machines } = useSettings();
  const name = machines.find((m) => m.id === machine)?.name || "this machine";
  const [state, setState] = useState<TerminalState | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const api = apiFor(machine);
  const agent = useAgentName();

  const load = useCallback(() => {
    setError("");
    apiFor(machine)
      .terminals()
      .then(setState)
      .catch((err: Error) =>
        setError(/\(404\)|Not found/i.test(err.message) ? `${name}'s Clod is older than the terminal. Update Clod there first.` : err.message),
      );
  }, [machine, name]);
  useEffect(() => {
    setState(null);
    load();
  }, [load]);

  const save = async (body: { enabled?: boolean; peers?: boolean; shell?: string | null }) => {
    setError("");
    try {
      await api.terminalSettings(body);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError((err as Error).message);
    }
    load();
  };

  const viaPeer = Boolean(state?.viaPeer);
  return (
    <>
      <p className="st-lead">
        A real shell in a session's folder, in the side panel's Terminal tab. It runs on {name} as the account Clod runs as, with everything that account can
        do, and keeps running when you close the page.
      </p>
      {state && !state.available && (
        <p className="st-note">
          The part that runs shells (node-pty) didn't install on {name}: run <code>npm install</code> in Clod's folder there, then restart Clod. (
          {state.unavailable})
        </p>
      )}
      <SettingsGroup>
        <SettingsRow
          title={`Terminal on ${name}`}
          hint={
            viaPeer && !state?.enabled
              ? `Switched off. Only someone signed in to ${name}'s own Clod can switch it on.`
              : "Lets anyone signed in open shells here. Switching it off closes the shells that are open."
          }
        >
          <Switch
            label={`Terminal on ${name}`}
            checked={Boolean(state?.enabled)}
            disabled={!state || (viaPeer && !state.enabled)}
            onChange={(on) => void save({ enabled: on })}
          />
        </SettingsRow>
        <SettingsRow
          title="Open from other machines"
          hint={
            viaPeer
              ? state?.peers
                ? `On: you're reaching ${name} through another machine, which is how this page opens shells there. Switch it off here or on ${name}.`
                : `Off. To open shells on ${name} from here, sign in to ${name}'s own Clod and switch this on there.`
              : `Off unless you switch it on. When on, the machines paired with ${name} can open shells here for whoever is signed in to them.`
          }
        >
          <Switch
            label="Open from other machines"
            checked={Boolean(state?.peers)}
            disabled={!state || !state.enabled || (viaPeer && !state.peers)}
            onChange={(on) => void save({ peers: on })}
          />
        </SettingsRow>
        <SettingsRow title="Shell" hint={`What a new shell on ${name} runs. Open shells keep theirs.`}>
          <Select
            className="align-end"
            label="Shell"
            disabled={!state?.shells.length || (viaPeer && !state.allowed)}
            value={state?.shell ?? ""}
            onChange={(v) => void save({ shell: v })}
            options={(state?.shells ?? []).map((s) => ({ value: s.id, label: s.label }))}
          />
        </SettingsRow>
      </SettingsGroup>
      <SavedNote saved={saved} error={error} />
      {state?.allowed && (
        <section className="st-group">
          <h3 className="st-group-h">Open now</h3>
          <ul className="st-card mv-list dev-list">
            {state.terminals.length === 0 && <li className="dev-empty">No shells open on {name}.</li>}
            {state.terminals.map((t) => (
              <li key={t.id} className="mv-row dev-item">
                <span className="dev-ic" aria-hidden="true">
                  <SquareTerminal size={16} strokeWidth={1.75} />
                </span>
                <span className="mv-main dev-main">
                  <span className="mv-name dev-name">
                    <span>{t.title}</span>
                    {t.exitCode !== null && <span className="machine-tag">ended</span>}
                  </span>
                  <span className="mv-sub dev-meta" title={t.cwd}>
                    {t.cwd} · opened {ago(t.createdAt)}
                  </span>
                </span>
                <button className="btn sm muted" onClick={() => void api.closeTerminal(t.id).then(load)}>
                  Close
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="st-note">
        {comboKeys(SHORTCUTS.terminal.combo).join("+")} opens and hides the Terminal tab. The commands {agent} ran are in the Commands tab next to it.
      </p>
    </>
  );
}
