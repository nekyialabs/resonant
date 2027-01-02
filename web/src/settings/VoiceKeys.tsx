import { useEffect, useState, type ReactNode } from "react";
import { apiFor, type VoiceServerInfo } from "../api";
import { forgetSpeechReady } from "../components/SpeakButton";
import { ago } from "../time";
import { usageLine } from "./CloudVoice";
import { SavedNote, SettingsRow } from "./ui";
import { useSaver, type VoiceSetup } from "./voiceSetup";

// Settings › Hearing › Keys: everything the voice jobs reach out to, in one place. The OpenRouter
// key (with a monthly cap and this month's use), the ElevenLabs key, and a voice server. Each key
// is pasted by hand and replaced by pasting a new one; the page is only ever told one is saved.

export function KeysGroup({ machine, machineName, setup }: { machine: string; machineName: string; setup: VoiceSetup }) {
  const { busy, error, saved, run } = useSaver();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { cloud, speaking } = setup;
  const [cap, setCap] = useState("");
  useEffect(() => setNote(null), [machine]);
  useEffect(() => setCap(cloud?.capUsd != null ? String(cloud.capUsd) : ""), [cloud?.capUsd]);

  const saveOpenRouter = (patch: Parameters<ReturnType<typeof apiFor>["setCloudVoice"]>[0]) =>
    run("save", async () => {
      setNote(null);
      setup.setCloud(await apiFor(machine).setCloudVoice(patch));
      forgetSpeechReady();
      if (patch.apiOnly !== undefined) await setup.reload();
    });
  const saveEleven = (key: string) =>
    run("save", async () => {
      setup.setSpeaking(await apiFor(machine).setSpeaking({ elevenlabs: { key } }));
      forgetSpeechReady();
      await setup.reload();
    });
  const check = () =>
    run(
      "check",
      async () => {
        setNote(null);
        const r = await apiFor(machine).testCloudVoice();
        setup.setCloud(r.info);
        setNote({ ok: r.ok, text: r.message });
      },
      false,
    );

  return (
    <section className="st-group">
      <h3 className="st-group-h">Keys</h3>
      <p className="st-note">Kept on {machineName}, and never shown again. To replace one, paste the new key over it.</p>
      <div className="st-card">
        {!setup.old.cloud && (
          <>
            <KeyRow
              title="OpenRouter key"
              label="OpenRouter key"
              howTo="From openrouter.ai: Settings, then API Keys. It hears voice notes, and can speak."
              placeholder="sk-or-…"
              machineName={machineName}
              hasKey={cloud?.hasKey}
              disabled={busy !== ""}
              onSave={(key) => saveOpenRouter({ key })}
              onForget={() => saveOpenRouter({ key: "", apiOnly: false })}
            />
            {cloud?.hasKey && (
              <>
                <SettingsRow title="Monthly cap" hint="OpenRouter stops for the month at this many dollars. Empty for no cap.">
                  <input
                    className="field mono st-cap"
                    inputMode="decimal"
                    aria-label="Monthly cap in dollars"
                    placeholder="none"
                    value={cap}
                    onChange={(e) => setCap(e.target.value)}
                    onBlur={() => {
                      const v = cap.trim().replace(/^\$/, "");
                      if (v !== (cloud.capUsd != null ? String(cloud.capUsd) : "")) void saveOpenRouter({ capUsd: v ? Number(v) : null });
                    }}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                </SettingsRow>
                <div className="st-row vs-acts">
                  <span className="st-row-hint cv-usage" role="status">
                    {usageLine(cloud)}
                  </span>
                  <span className="vs-gap" />
                  <button type="button" className="btn sm" disabled={busy !== ""} onClick={() => void check()}>
                    {busy === "check" ? "Checking…" : "Check the key"}
                  </button>
                </div>
              </>
            )}
          </>
        )}
        {!setup.old.speaking && (
          <KeyRow
            title="ElevenLabs key"
            label="ElevenLabs API key"
            howTo="From elevenlabs.io: Developers, then API keys. It can speak."
            placeholder="sk_…"
            machineName={machineName}
            hasKey={speaking?.elevenlabs.hasKey}
            disabled={busy !== ""}
            onSave={saveEleven}
            onForget={() => saveEleven("")}
          />
        )}
        <VoiceServerRows machine={machine} machineName={machineName} setup={setup} />
      </div>
      <SavedNote saved={saved} error={error} />
      {note && (
        <p className={`small ${note.ok ? "mv-note" : "mv-warn"}`} role="status">
          {note.text}
        </p>
      )}
    </section>
  );
}

/** A key: pasted and saved on Enter or leaving the field, replaced by pasting another, or forgotten. */
export function KeyRow(props: {
  title: string;
  label: string;
  howTo: ReactNode;
  placeholder: string;
  machineName: string;
  hasKey: boolean | undefined;
  disabled: boolean;
  onSave: (key: string) => Promise<boolean>;
  onForget: () => void;
}) {
  const [key, setKey] = useState("");
  const loading = props.hasKey === undefined;
  return (
    <SettingsRow title={props.title} hint={props.hasKey ? `Saved on ${props.machineName}. Paste a new one to replace it.` : props.howTo}>
      <input
        className="field mono"
        type="password"
        aria-label={props.label}
        placeholder={props.hasKey ? "•••••••• saved" : props.placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={loading}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        onBlur={() => {
          const k = key.trim();
          if (k) void props.onSave(k).then((ok) => ok && setKey(""));
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      {props.hasKey && !key && (
        <button type="button" className="btn sm muted" aria-label={`Forget the ${props.title}`} disabled={props.disabled} onClick={props.onForget}>
          Forget
        </button>
      )}
    </SettingsRow>
  );
}

const JOB_NAMES: Record<string, string> = { words: "words", sounds: "sounds", tone: "tone", voice: "speaking" };
const listOf = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));

/** The status line: "Connected to studio-pc: words, sounds and tone. Last used 2 min ago." */
export function voiceServerLine(v: VoiceServerInfo): string {
  const name = v.server ?? "the voice server";
  const s = v.status;
  const used = v.lastUsed ? ` Last used ${ago(Date.parse(v.lastUsed))}.` : " Not used yet.";
  if (!v.on) return `Connected to ${name}. Voice notes are heard here; pick it under Heard by to use it.`;
  if (!s) return `Connected to ${name}.${used}`;
  if (s.state === "paused") return `${name} is paused, so voice messages are heard here until it resumes.`;
  if (s.state === "refused") return `${name} no longer knows this machine's key (${s.why}). Connect again with a new link.`;
  if (s.state === "off") return `${name} isn't answering (${s.why}), so voice messages are heard here.`;
  const jobs = (s.jobs ?? []).filter((j) => j !== "voice").map((j) => JOB_NAMES[j] ?? j);
  return `Connected to ${name}${jobs.length ? `: ${listOf(jobs)}` : ""}.${used}`;
}

/**
 * A voice server (Resonant Voice on a computer with a graphics card): connected by pasting the
 * link its page gives, then tested or disconnected. Whether it hears is chosen under Heard by.
 */
function VoiceServerRows({ machine, machineName, setup }: { machine: string; machineName: string; setup: VoiceSetup }) {
  const { busy, error, run } = useSaver();
  const [link, setLink] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const info = setup.server;
  useEffect(() => {
    setNote(null);
    setConfirming(false);
  }, [machine]);

  if (setup.old.server) return <SettingsRow title="Voice server" hint={`Update ${machineName}'s Resonant to use this.`} />;

  const act = (what: string, fn: () => Promise<void>) =>
    run(
      what,
      async () => {
        setNote(null);
        await fn();
      },
      false,
    );
  const connect = () =>
    act("connect", async () => {
      setup.setServer(await apiFor(machine).connectVoiceServer(link));
      setLink("");
    });
  const test = () =>
    act("test", async () => {
      const r = await apiFor(machine).testVoiceServer();
      setup.setServer(r.info);
      setNote({ ok: r.ok, text: r.message });
    });
  const disconnect = () =>
    act("disconnect", async () => {
      setConfirming(false);
      const name = info?.server ?? "the voice server";
      setup.setServer(await apiFor(machine).disconnectVoiceServer());
      setNote({ ok: true, text: `Disconnected from ${name}. Voice messages are heard here.` });
    });

  const notes = (
    <>
      {error && <p className="error small vs-msg">{error}</p>}
      {note && (
        <p className={`small vs-msg ${note.ok ? "mv-note" : "mv-warn"}`} role="status">
          {note.text}
        </p>
      )}
    </>
  );

  if (!info || !info.connected) {
    return (
      <form
        className="st-row vs-connect"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <div className="st-row-text">
          <div className="st-row-title">Voice server</div>
          <div className="st-row-hint">
            Optional: Resonant Voice on a computer with a graphics card hears and speaks, free and quicker. On its page press <strong>Connect a machine</strong>
            , then paste the link here. It works once, for 10 minutes.
          </div>
        </div>
        <div className="mv-pair">
          <label>
            <span className="sr-only">Voice server connect link</span>
            <input
              className="field mono"
              placeholder="https://pc.your-tailnet.ts.net:8443/connect/…"
              value={link}
              autoComplete="off"
              spellCheck={false}
              disabled={!info}
              onChange={(e) => setLink(e.target.value)}
            />
          </label>
          <button className="btn primary" disabled={!info || busy !== "" || !link.trim()}>
            {busy === "connect" ? "Connecting…" : "Connect"}
          </button>
        </div>
        {notes}
      </form>
    );
  }

  const live = info.on && info.status?.state === "on";
  return (
    <>
      <div className="mv-row vs-status">
        <span className={`conn ${live ? "on" : ""}`} aria-hidden="true" />
        <span className="mv-main">
          <span className="st-row-title">Voice server</span>
          <span className="vs-line" role="status">
            {voiceServerLine(info)}
          </span>
          <span className="mv-sub">
            {info.url}
            {info.keyName ? ` · knows this machine as ${info.keyName}` : ""}
          </span>
        </span>
      </div>
      <div className="st-row vs-acts">
        <button type="button" className="btn sm" disabled={busy !== ""} onClick={() => void test()}>
          {busy === "test" ? "Testing…" : "Test"}
        </button>
        <span className="vs-gap" />
        {confirming ? (
          <span className="mv-confirm">
            <button type="button" className="btn sm danger" disabled={busy !== ""} onClick={() => void disconnect()}>
              Disconnect
            </button>
            <button type="button" className="btn sm muted" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button type="button" className="btn sm muted" disabled={busy !== ""} onClick={() => setConfirming(true)}>
            Disconnect
          </button>
        )}
      </div>
      {notes}
    </>
  );
}
