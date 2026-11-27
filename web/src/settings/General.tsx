import { useEffect, useState } from "react";
import { House, X } from "lucide-react";
import { api, apiFor, LOCAL, type SessionSummary } from "../api";
import type { ContextNoteMode, VoiceListening } from "../../../server/protocol";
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

/** How a machine's Clod behaves, and this machine's password and passkeys. */
export function GeneralSection() {
  const { machine, machines } = useSettings();
  const { settings, error, saved, save } = useMachineSettings(machine);
  const name = machines.find((m) => m.id === machine)?.name || "this machine";

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          title="Agent's name"
          hint={`What the agent on ${name} is called: in the message box, on Home, in reactions and notifications. Claude Code and model names stay as they are.`}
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
              ? `${name}'s Clod is older than this setting. Update it to let ${settings.agentName || DEFAULT_AGENT} hear how full its context window is.`
              : `A hidden line in front of your message with how full the context window was after the last reply, and how much room is left before Claude Code compacts. You don't see it in the chat. ${settings?.agentName || DEFAULT_AGENT} can also check any time with Clod's context tool.`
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
          title="Voice messages"
          hint={
            settings && settings.voiceListening === undefined
              ? `${name}'s Clod is older than voice messages. Update it to choose how they're heard.`
              : `How ${name} hears the voice messages you record. Just the words is quicker. Full listening also hears background sounds, music and singing, and draws a picture of any music. Audio files you attach are always heard in full.`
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
          title="claude.ai artifacts"
          hint={
            settings && settings.claudeArtifacts === undefined
              ? `${name}'s Clod is older than this setting. Update it from Settings › Claude Code there first.`
              : `Sessions on ${name} can publish pages to your claude.ai account and open your claude.ai artifacts from a link. Each one also opens here, beside the chat, as a copy; the live page stays on claude.ai. New sessions get it; open ones when they next start.`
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
      <HomeSessionsGroup machine={machine} ids={settings?.noResume} onSave={(ids) => save({ noResume: ids })} />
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

/**
 * Whether sessions on a machine start with Clod's "your space" guide at the end of Claude Code's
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
        title={`Tell ${agent} about Clod`}
        hint={`${machineName}'s Clod is older than this setting. Update it from Settings › Claude Code there to give ${agent} a guide to Clod.`}
      />
    );
  }
  return (
    <>
      <SettingsRow
        title={`Tell ${agent} about Clod`}
        hint={
          <>
            When a session starts on {machineName}, {agent} reads a short guide at the end of Claude Code's system prompt: which machine this is, how you see the
            chat, what Clod's notes in a message mean, and which of Clod's tools to use when. Read once per session, never per turn. Sessions that are already
            open keep what they started with.{" "}
            <button type="button" className="st-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? "Hide it" : `See what ${agent} reads`}
            </button>
          </>
        }
      >
        <Switch checked={on ?? true} disabled={on === undefined} label={`Tell ${agent} about Clod`} onChange={onChange} />
      </SettingsRow>
      {open && (
        <div className="st-orientation">
          {error ? (
            <p className="error small">{error}</p>
          ) : text === null ? (
            <p className="st-note">Loading…</p>
          ) : (
            <>
              {on === false && <p className="st-note">Off on {machineName}. This is what {agent} would read with it on.</p>}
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

/**
 * Home sessions: sessions an agent lives in, run by another app. Clod lists them and shows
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
        Sessions an agent lives in, run by another app such as Claude Desktop. Clod shows them and you can read them here, but it never opens them: no
        sending, regenerating, forking or taking over, so there's never a second one writing to the same conversation. You can also mark one from its
        row in the sidebar.
      </p>
      <div className="st-card">
        {list.length === 0 && <div className="st-row st-note">None. Every session can be opened here.</div>}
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
                aria-label={`Let Clod open ${s?.title ?? id}`}
                title="Take off the list: Clod may open it again"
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
