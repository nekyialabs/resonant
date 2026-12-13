import { useEffect, useState } from "react";
import { House, X } from "lucide-react";
import { api, apiFor, LOCAL, type SessionSummary } from "../api";
import type { ContextNoteMode, SpeechModelChoice, VoiceListening } from "../../../server/protocol";
import { Select, type SelectOption } from "../components/ui/Select";
import { folderName } from "../folders";
import { ago } from "../time";
import { useSettings } from "./sections";
import { MinutesField, SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { agentRenamed, DEFAULT_AGENT } from "../agent";
import { Switch } from "./ext";
import { useMachineSettings } from "./useMachineSettings";
import { PasskeysGroup } from "./Passkeys";

const CONTEXT_NOTE_OPTIONS: SelectOption[] = [
  { value: "half", label: "Once it's past half" },
  { value: "always", label: "With every message" },
  { value: "off", label: "Only when it asks" },
];

/** How a machine's Resonant behaves, and this machine's password and passkeys. */
export function GeneralSection() {
  const { machine, machines } = useSettings();
  const { settings, error, saved, save } = useMachineSettings(machine);
  const name = machines.find((m) => m.id === machine)?.name || "this machine";

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title="Agent's name"
          hint={`What the agent on ${name} is called across Resonant.`}
        >
          <AgentNameField
            value={settings?.agentName}
            onSave={async (v) => {
              await save({ agentName: v || null });
              agentRenamed();
            }}
          />
        </SettingsRow>
        <TellAgentRow
          machine={machine}
          machineName={name}
          agent={settings?.agentName || DEFAULT_AGENT}
          on={settings ? settings.tellAgent !== false : undefined}
          supported={!settings || settings.tellAgent !== undefined}
          onChange={(on) => void save({ tellAgent: on })}
        />
        <SettingsRow
          title={`Tell ${settings?.agentName || DEFAULT_AGENT} how full its context is`}
          hint={
            settings && settings.contextNote === undefined
              ? `Update ${name}'s Resonant to use this.`
              : `A hidden note on your message saying how much room is left before Claude Code compacts. ${settings?.agentName || DEFAULT_AGENT} can also check whenever it likes.`
          }
        >
          <Select
            className="align-end"
            label="When to tell the agent how full its context is"
            disabled={!settings || settings.contextNote === undefined}
            value={settings?.contextNote ?? "half"}
            onChange={(v) => void save({ contextNote: v as ContextNoteMode })}
            options={CONTEXT_NOTE_OPTIONS}
          />
        </SettingsRow>
        <SettingsRow
          title={`Remind ${settings?.agentName || DEFAULT_AGENT} to look at Home`}
          hint={
            settings && settings.homeNote === undefined
              ? `Update ${name}'s Resonant to use this.`
              : "At most once each morning, afternoon and evening, a hidden note on your message, only when Home has gone stale: the mantel unchanged for 6 hours, a note from you not seen yet, a countdown that has passed, or your card changed."
          }
        >
          {(!settings || settings.homeNote !== undefined) && (
            <Switch
              checked={settings?.homeNote ?? true}
              disabled={!settings}
              label={`Remind ${settings?.agentName || DEFAULT_AGENT} to look at Home`}
              onChange={(on) => void save({ homeNote: on })}
            />
          )}
        </SettingsRow>
        <SettingsRow
          title="Voice messages"
          hint={
            settings && settings.voiceListening === undefined
              ? `Update ${name}'s Resonant to use this.`
              : "Just the words is quicker, and still measures the voice. Full listening also names the sounds, from the voice and the room around it. Attached audio is always heard in full."
          }
        >
          <Select
            className="align-end"
            label="Voice messages"
            disabled={!settings || settings.voiceListening === undefined}
            value={settings?.voiceListening ?? "words"}
            onChange={(v) => void save({ voiceListening: v as VoiceListening })}
            options={[
              { value: "words", label: "Just the words" },
              { value: "full", label: "Full listening" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title="Speech to text"
          hint={
            settings && settings.speechModel === undefined
              ? `Update ${name}'s Resonant to use this.`
              : speechHint(settings?.speechModels ?? [], settings?.speechStatus ?? null)
          }
        >
          <Select
            className="align-end"
            label="Speech to text model"
            disabled={!settings || settings.speechModel === undefined}
            value={settings?.speechModel ?? "auto"}
            onChange={(v) => void save({ speechModel: v })}
            options={speechOptions(settings?.speechModels ?? [])}
          />
        </SettingsRow>
        <SettingsRow
          title="claude.ai artifacts"
          hint={
            settings && settings.claudeArtifacts === undefined
              ? `Update ${name}'s Resonant to use this.`
              : "Sessions can publish pages to your claude.ai account and open your claude.ai artifacts. Each opens here beside the chat as a copy; the live page stays on claude.ai. Applies to new sessions."
          }
        >
          {(!settings || settings.claudeArtifacts !== undefined) && (
            <Switch
              checked={settings?.claudeArtifacts ?? false}
              disabled={!settings}
              label="Let sessions use claude.ai artifacts"
              onChange={(on) => void save({ claudeArtifacts: on })}
            />
          )}
        </SettingsRow>
        <SettingsRow
          title="Close idle sessions after"
          hint="Open sessions keep Claude Code running. After this long idle they close, and pick up where they left off next time."
        >
          <MinutesField label="Idle minutes" value={settings?.idleCloseMinutes} max={24 * 60} onSave={(n) => save({ idleCloseMinutes: n })} />
        </SettingsRow>
        <SettingsRow
          title="Treat as open in a terminal for"
          hint="If something else changed a session this recently, Resonant treats it as still open there and offers a copy instead."
        >
          <MinutesField label="Minutes" value={settings?.liveWindowMinutes} max={120} onSave={(n) => save({ liveWindowMinutes: n })} />
        </SettingsRow>
        <SettingsRow
          title="Time zone"
          hint={
            <>
              Routines on {name} follow it. Change it with <code>RESONANT_TIMEZONE</code> in its <code>.env</code>.
            </>
          }
        >
          <span className="st-value">{settings?.timeZone ?? "…"}</span>
        </SettingsRow>
      </SettingsGroup>
      <HomeSessionsGroup machine={machine} ids={settings?.noResume} onSave={(ids) => save({ noResume: ids })} />
      <SavedNote saved={saved} error={error} />
      {machine === LOCAL ? (
        <>
          <PasswordForm />
          <PasskeysGroup />
        </>
      ) : (
        <p className="st-note">Change {name}'s password from its own Resonant.</p>
      )}
    </>
  );
}

/**
 * Whether sessions on a machine start with Resonant's "your space" guide at the end of Claude Code's
 * system prompt, and a look at what it says.
 */
function TellAgentRow({
  machine,
  machineName,
  agent,
  on,
  supported,
  onChange,
}: {
  machine: string;
  machineName: string;
  agent: string;
  on: boolean | undefined;
  supported: boolean;
  onChange: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setOpen(false);
    setText(null);
    setError("");
  }, [machine]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError("");
    apiFor(machine)
      .agentOrientation()
      .then((r) => !cancelled && setText(r.text))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [open, machine, agent]);

  if (!supported) {
    return (
      <SettingsRow
        title={`Tell ${agent} about Resonant`}
        hint={`Update ${machineName}'s Resonant to use this.`}
      />
    );
  }
  return (
    <>
      <SettingsRow
        title={`Tell ${agent} about Resonant`}
        hint={
          <>
            A short guide to Resonant, added to the system prompt when a session starts. Sessions already open keep the one they started with.{" "}
            <button type="button" className="st-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? "Hide it" : `See what ${agent} reads`}
            </button>
          </>
        }
      >
        <Switch checked={on ?? true} disabled={on === undefined} label={`Tell ${agent} about Resonant`} onChange={onChange} />
      </SettingsRow>
      {open && (
        <div className="st-orientation">
          {error ? (
            <p className="error small">{error}</p>
          ) : text === null ? (
            <p className="st-note">Loading…</p>
          ) : (
            <>
              {on === false && <p className="st-note">Off on {machineName}. With it on, {agent} would read:</p>}
              <pre>{text}</pre>
            </>
          )}
        </div>
      )}
    </>
  );
}

/** The agent's name, saved when you leave the field or press Enter. Empty goes back to Claude. */
function AgentNameField({ value, onSave }: { value: string | undefined; onSave: (name: string) => Promise<void> }) {
  const saved = value === undefined || value === DEFAULT_AGENT ? "" : value;
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const commit = () => {
    const next = text.replace(/\s+/g, " ").trim();
    if (next !== text) setText(next);
    if (next !== saved) void onSave(next);
  };
  return (
    <input
      className="field st-agent-name"
      aria-label="Agent's name"
      placeholder={DEFAULT_AGENT}
      maxLength={40}
      autoComplete="off"
      spellCheck={false}
      value={text}
      disabled={value === undefined}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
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
          setNote({ ok: true, text: "Changed. Your other devices sign in again with the new password or a passkey." });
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
            {mismatch ? "The new passwords don't match." : (note?.text ?? "At least 8 characters.")}
          </span>
          <button className="btn sm primary" disabled={busy || !current || next.length < 8 || next !== again}>
            {busy ? "Changing…" : "Change password"}
          </button>
        </div>
      </div>
    </form>
  );
}

/**
 * Home sessions: sessions an agent lives in, run by another app. Resonant lists them and shows
 * them, but never sends to them, regenerates or forks them, or takes them over. They're picked
 * by title, here or from a session's row (Make it a home session); nobody needs to know an id.
 */
function HomeSessionsGroup({ machine, ids, onSave }: { machine: string; ids: string[] | undefined; onSave: (ids: string[]) => Promise<void> }) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [adding, setAdding] = useState("");
  useEffect(() => {
    let cancelled = false;
    apiFor(machine)
      .sessions()
      .then((r) => !cancelled && setSessions(r.sessions))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [machine]);
  const byId = new Map(sessions.map((s) => [s.sessionId.toLowerCase(), s]));
  const list = ids ?? [];
  // Newest first, so the session the agent is living in now is near the top.
  const options: SelectOption[] = sessions
    .filter((s) => !list.includes(s.sessionId.toLowerCase()))
    .sort((a, b) => b.lastModified - a.lastModified)
    .slice(0, 60)
    .map((s) => ({ value: s.sessionId.toLowerCase(), label: s.title, sub: `${folderName(s.cwd)} · ${ago(s.lastModified)}` }));
  const add = () => {
    if (!adding || list.includes(adding)) return;
    void onSave([...list, adding]).then(() => setAdding(""));
  };

  return (
    <section className="st-group">
      <h3 className="st-group-h">Home sessions</h3>
      <p className="st-note">
        Sessions an agent lives in, run by another app like Claude Desktop. Resonant shows them but never sends to them, forks them or takes them over. You
        can also mark one from its row in the sidebar.
      </p>
      <div className="st-card">
        {list.length === 0 && <div className="st-row st-note">None yet.</div>}
        {list.map((id) => {
          const s = byId.get(id);
          return (
            <div className="st-row st-home-row" key={id}>
              <House className="st-row-ic" size={15} strokeWidth={1.75} aria-hidden="true" />
              <div className="st-row-text">
                <div className="st-row-title">{s?.title ?? "Not on this machine's list"}</div>
                <div className="st-row-hint">{s ? `${folderName(s.cwd)} · ${ago(s.lastModified)}` : <code>{id}</code>}</div>
              </div>
              <button
                type="button"
                className="btn icon xs muted"
                aria-label={`Let Resonant open ${s?.title ?? id}`}
                title="Take off the list: Resonant may open it again"
                onClick={() => void onSave(list.filter((x) => x !== id))}
              >
                <X size={14} strokeWidth={1.9} aria-hidden="true" />
              </button>
            </div>
          );
        })}
        <form
          className="st-row st-home-pick"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Select
            label="Session to make a home session"
            className="st-home-add"
            value={adding}
            options={options}
            onChange={setAdding}
            placeholder={ids === undefined ? "Loading…" : options.length ? "Pick a session…" : "No other sessions here"}
            disabled={ids === undefined || !options.length}
          />
          <button className="btn sm" disabled={!adding}>
            Add
          </button>
        </form>
      </div>
    </section>
  );
}

/** The speech models a machine offers, best available first. */
function speechOptions(models: SpeechModelChoice[]): SelectOption[] {
  const rec = models.find((m) => m.recommended);
  return [
    { value: "auto", label: rec ? `Best available (${rec.label})` : "Best available" },
    ...models.map((m) => ({
      value: m.id,
      label: `${m.label}${m.english ? " (English)" : ""}`,
      sub: m.installed ? "on this machine" : `${m.mb} MB`,
    })),
  ];
}

function speechHint(models: SpeechModelChoice[], status: string | null): string {
  const rec = models.find((m) => m.recommended);
  const about = rec ? `${rec.label} gets the most words right${rec.english ? " in English" : ""}, accents included.` : "";
  return status ? `${about} Now: ${status}.`.trim() : about || "Which model writes down what's said.";
}
