import { useEffect, useState } from "react";
import { apiFor, type VoiceServerInfo } from "../api";
import type { RequestError } from "../httpError";
import type { SpeechModelChoice, VoiceListening } from "../../../server/protocol";
import { Select, type SelectOption } from "../components/ui/Select";
import { ago } from "../time";
import { Switch } from "./ext";
import { useSettings } from "./sections";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { useMachineSettings } from "./useMachineSettings";

/** How a machine hears voice messages: just the words or in full, which speech model, and a voice server. */
export function HearingSection() {
  const { machine, machines } = useSettings();
  const { settings, error, saved, save } = useMachineSettings(machine);
  const name = machines.find((m) => m.id === machine)?.name || "this machine";

  return (
    <>
      <SettingsGroup>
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
      </SettingsGroup>
      <SavedNote saved={saved} error={error} />
      <VoiceServerGroup machine={machine} machineName={name} />
    </>
  );
}

const JOB_NAMES: Record<string, string> = { words: "words", sounds: "sounds", tone: "tone", voice: "speaking" };
const listOf = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));

/** The status line: "Connected to studio-pc: words, sounds and tone. Last used 2 min ago." */
export function voiceServerLine(v: VoiceServerInfo): string {
  const name = v.server ?? "the voice server";
  const s = v.status;
  const used = v.lastUsed ? ` Last used ${ago(Date.parse(v.lastUsed))}.` : " Not used yet.";
  if (!v.on) return `Connected to ${name}, but switched off: voice messages are heard here.`;
  if (!s) return `Connected to ${name}.${used}`;
  if (s.state === "paused") return `${name} is paused, so voice messages are heard here until it resumes.`;
  if (s.state === "refused") return `${name} no longer knows this machine's key (${s.why}). Connect again with a new link.`;
  if (s.state === "off") return `${name} isn't answering (${s.why}), so voice messages are heard here.`;
  const jobs = (s.jobs ?? []).filter((j) => j !== "voice").map((j) => JOB_NAMES[j] ?? j);
  return `Connected to ${name}${jobs.length ? `: ${listOf(jobs)}` : ""}.${used}`;
}

/**
 * A voice server (Resonant Voice on a machine with a graphics card) that hears voice messages
 * first. Connected by pasting the link its page gives; nothing to type but that.
 */
function VoiceServerGroup({ machine, machineName }: { machine: string; machineName: string }) {
  const [info, setInfo] = useState<VoiceServerInfo | null>(null);
  const [old, setOld] = useState(false);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<"" | "connect" | "test" | "disconnect">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setOld(false);
    setError("");
    setNote(null);
    setConfirming(false);
    apiFor(machine)
      .voiceServer()
      .then((v) => !cancelled && setInfo(v))
      .catch((err: RequestError) => {
        if (cancelled) return;
        if (err.status === 404) setOld(true);
        else setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [machine]);

  const run = async (what: typeof busy, fn: () => Promise<void>) => {
    setBusy(what);
    setError("");
    setNote(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  };

  const connect = () =>
    run("connect", async () => {
      const v = await apiFor(machine).connectVoiceServer(link);
      setLink("");
      setInfo(v);
    });
  const test = () =>
    run("test", async () => {
      const r = await apiFor(machine).testVoiceServer();
      setInfo(r.info);
      setNote({ ok: r.ok, text: r.message });
    });
  const disconnect = () =>
    run("disconnect", async () => {
      setConfirming(false);
      const name = info?.server ?? "the voice server";
      setInfo(await apiFor(machine).disconnectVoiceServer());
      setNote({ ok: true, text: `Disconnected from ${name}. Voice messages are heard here.` });
    });
  const setOn = (on: boolean) =>
    run("", async () => {
      setInfo(await apiFor(machine).setVoiceServerOn(on));
    });

  const intro = (
    <p className="st-note">
      Optional. {machineName} hears voice messages itself with Resonant's built-in hearing, and that needs nothing more. If you run Resonant Voice on a computer
      with a graphics card, connect it here: it hears them first, quicker, and says how the voice sounded. When it's off or slow, {machineName} hears them
      itself, as it does now.
    </p>
  );

  if (old) {
    return (
      <SettingsGroup title="Voice server">
        <SettingsRow title="Voice server" hint={`Update ${machineName}'s Resonant to use this.`} />
      </SettingsGroup>
    );
  }

  if (!info || !info.connected) {
    return (
      <form
        className="st-group vs-connect"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <h3 className="st-group-h">Voice server</h3>
        {intro}
        <ol className="mv-steps">
          <li>
            On the voice server's page, press <strong>Connect a machine</strong>. The link works once, for 10 minutes.
          </li>
          <li>Paste the link here.</li>
        </ol>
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
        {error && <p className="error small">{error}</p>}
        {note && (
          <p className="small mv-note" role="status">
            {note.text}
          </p>
        )}
      </form>
    );
  }

  const live = info.on && info.status?.state === "on";
  return (
    <section className="st-group">
      <h3 className="st-group-h">Voice server</h3>
      {intro}
      <div className="st-card">
        <div className="mv-row vs-status">
          <span className={`conn ${live ? "on" : ""}`} aria-hidden="true" />
          <span className="mv-main">
            <span className="vs-line" role="status">
              {voiceServerLine(info)}
            </span>
            <span className="mv-sub">
              {info.url}
              {info.keyName ? ` · knows this machine as ${info.keyName}` : ""}
            </span>
          </span>
        </div>
        <SettingsRow
          title="Hear on the voice server when it's on"
          hint={`Off: ${machineName} hears every voice message itself, and keeps the connection for later.`}
        >
          <Switch checked={info.on !== false} disabled={busy !== ""} label="Hear on the voice server when it's on" onChange={(on) => void setOn(on)} />
        </SettingsRow>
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
      </div>
      {error && <p className="error small">{error}</p>}
      {note && (
        <p className={`small ${note.ok ? "mv-note" : "mv-warn"}`} role="status">
          {note.text}
        </p>
      )}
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
  return status ? `${about} Now: ${status.replace(/\.$/, "")}.`.trim() : about || "Which model writes down what's said.";
}
