import { useEffect, useState } from "react";
import { apiFor, type CloudVoiceInfo, type CloudVoicePatch } from "../api";
import { useAgentName } from "../agent";
import { forgetSpeechReady } from "../components/SpeakButton";
import type { RequestError } from "../httpError";
import type { CloudModel } from "../../../server/protocol";
import { Select, type SelectOption } from "../components/ui/Select";
import { Switch } from "./ext";
import { SavedNote, SettingsRow } from "./ui";

// Settings › Hearing › Cloud: the person's own OpenRouter key, typed in and replaced here by hand,
// and which voice jobs go to the cloud (server/cloud-voice.ts). The key never comes back to the page.

/** "$0.09 an hour", "$13 per million characters": a model's rough price, for the picker. */
function price(m: CloudModel): string | undefined {
  if (m.perHour !== undefined) return `about $${m.perHour.toFixed(2)} an hour`;
  if (m.perMillionChars !== undefined) return `$${m.perMillionChars} per million characters`;
  return undefined;
}

/** The offered models, and the chosen one when it isn't among them (any OpenRouter id works). */
export function modelOptions(models: CloudModel[], current: string): SelectOption[] {
  const opts: SelectOption[] = models.map((m) => ({ value: m.id, label: m.label, sub: price(m) }));
  if (current && !models.some((m) => m.id === current)) opts.push({ value: current, label: current });
  return opts;
}

const hours = (seconds: number) => (seconds < 360 ? `${Math.round(seconds / 60)} min` : `${(seconds / 3600).toFixed(1)} h`);

/** "This month: $0.42. 1.3 h written down, 40 min listened to, 12,400 characters spoken." */
export function usageLine(c: CloudVoiceInfo): string {
  const u = c.usage;
  const bits = [
    u.words.seconds ? `${hours(u.words.seconds)} written down` : "",
    u.listening.seconds ? `${hours(u.listening.seconds)} listened to` : "",
    u.speaking.characters ? `${u.speaking.characters.toLocaleString("en")} characters spoken` : "",
  ].filter(Boolean);
  const cap = c.capUsd !== null ? ` of a $${c.capUsd} cap${c.capReached ? ", reached: everything is done here until next month" : ""}` : "";
  return `This month: $${c.spentUsd.toFixed(2)}${cap}.${bits.length ? ` ${bits.join(", ")}.` : " Nothing sent yet."}`;
}

/**
 * The cloud group. `cloud` is held by the Hearing section, since Speaking reads it too; null while
 * it loads, or when the machine's Resonant is older than this.
 */
export function CloudGroup({
  machine,
  machineName,
  cloud,
  setCloud,
  old,
}: {
  machine: string;
  machineName: string;
  cloud: CloudVoiceInfo | null;
  setCloud: (c: CloudVoiceInfo) => void;
  old: boolean;
}) {
  const agent = useAgentName();
  const [key, setKey] = useState("");
  const [cap, setCap] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test">("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setKey("");
    setNote(null);
    setError("");
  }, [machine]);
  useEffect(() => setCap(cloud?.capUsd != null ? String(cloud.capUsd) : ""), [cloud?.capUsd]);

  const save = async (patch: CloudVoicePatch) => {
    setBusy("save");
    setError("");
    setSaved(false);
    setNote(null);
    try {
      setCloud(await apiFor(machine).setCloudVoice(patch));
      forgetSpeechReady();
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  };

  const test = async () => {
    setBusy("test");
    setError("");
    setNote(null);
    try {
      const r = await apiFor(machine).testCloudVoice();
      setCloud(r.info);
      setNote({ ok: r.ok, text: r.message });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  };

  const saveKey = () => {
    const k = key.trim();
    if (k) void save({ key: k }).then((ok) => ok && setKey(""));
  };

  if (old) return null;

  const c = cloud;
  const off = !c || busy !== "";
  const noKey = !c?.hasKey;
  return (
    <section className="st-group">
      <h3 className="st-group-h">Cloud</h3>
      <p className="st-note">
        Optional. With your own OpenRouter key, {machineName} can send its voice work to the cloud: writing down voice notes, listening to how they sound, and{" "}
        {agent}'s speaking. Your voice leaves {machineName} for it, and every request asks for providers that keep nothing.
      </p>
      <div className="st-card">
        <SettingsRow
          title="OpenRouter key"
          hint={
            c?.hasKey ? `Saved on ${machineName}. Paste a new one to replace it.` : "From openrouter.ai: Settings, then API Keys. It stays on this machine."
          }
        >
          <input
            className="field mono"
            type="password"
            aria-label="OpenRouter key"
            placeholder={c?.hasKey ? "•••••••• saved" : "sk-or-…"}
            autoComplete="off"
            spellCheck={false}
            disabled={!c}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onBlur={saveKey}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          {c?.hasKey && !key && (
            <button type="button" className="btn sm muted" disabled={off} onClick={() => void save({ key: "", apiOnly: false })}>
              Forget
            </button>
          )}
        </SettingsRow>
        <SettingsRow
          title="API only"
          hint={`Writing down, listening and speaking all in the cloud, so ${machineName} needs no speech models of its own. Off puts Speaking back as it was.`}
        >
          <Switch checked={Boolean(c?.apiOnly)} disabled={off || noKey} label="API only" onChange={(on) => void save({ apiOnly: on })} />
        </SettingsRow>
        <SettingsRow title="Write down voice notes" hint="What was said, with times for each word, so pace and pauses are still measured here.">
          <Switch
            checked={Boolean(c?.words.on)}
            disabled={off || noKey}
            label="Write down voice notes in the cloud"
            onChange={(on) => void save({ words: { on } })}
          />
        </SettingsRow>
        {c?.words.on && (
          <SettingsRow title="Speech to text model">
            <Select
              className="align-end"
              label="Cloud speech to text model"
              disabled={off}
              value={c.words.model}
              onChange={(v) => void save({ words: { model: v } })}
              options={modelOptions(c.models.words, c.words.model)}
            />
          </SettingsRow>
        )}
        <SettingsRow title="Listen to voice notes" hint="How the voice sounded, what was around it, and the sounds heard, as observations, not verdicts.">
          <Switch
            checked={Boolean(c?.listening.on)}
            disabled={off || noKey}
            label="Listen to voice notes in the cloud"
            onChange={(on) => void save({ listening: { on } })}
          />
        </SettingsRow>
        {c?.listening.on && (
          <SettingsRow title="Listening model" hint={`At most the first ${Math.round(c.listening.maxSeconds / 60)} minutes of each recording are sent.`}>
            <Select
              className="align-end"
              label="Cloud listening model"
              disabled={off}
              value={c.listening.model}
              onChange={(v) => void save({ listening: { model: v } })}
              options={modelOptions(c.models.listening, c.listening.model)}
            />
          </SettingsRow>
        )}
        <SettingsRow title="Hear here too" hint={`When the cloud misses, ${machineName} hears the note itself. Off: the note just says the cloud couldn't.`}>
          <Switch checked={c?.hereToo !== false} disabled={off} label="Hear here too when the cloud misses" onChange={(on) => void save({ hereToo: on })} />
        </SettingsRow>
        <SettingsRow title="Monthly cap" hint="Stop using the cloud this month at this many dollars. Empty for no cap.">
          <input
            className="field mono st-cap"
            inputMode="decimal"
            aria-label="Monthly cap in dollars"
            placeholder="none"
            disabled={!c}
            value={cap}
            onChange={(e) => setCap(e.target.value)}
            onBlur={() => {
              const v = cap.trim().replace(/^\$/, "");
              const now = c?.capUsd != null ? String(c.capUsd) : "";
              if (v !== now) void save({ capUsd: v ? Number(v) : null });
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </SettingsRow>
        <div className="st-row vs-acts">
          <span className="st-row-hint cv-usage" role="status">
            {c ? usageLine(c) : ""}
          </span>
          <span className="vs-gap" />
          <button type="button" className="btn sm" disabled={off || noKey} onClick={() => void test()}>
            {busy === "test" ? "Checking…" : "Check the key"}
          </button>
        </div>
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

/** Speaking › Cloud: which speech model, and which of its voices. */
export function CloudSpeakingRows({
  machine,
  cloud,
  setCloud,
  setError,
}: {
  machine: string;
  cloud: CloudVoiceInfo;
  setCloud: (c: CloudVoiceInfo) => void;
  setError: (e: string) => void;
}) {
  const [voice, setVoice] = useState(cloud.speaking.voice);
  useEffect(() => setVoice(cloud.speaking.voice), [cloud.speaking.voice]);
  const usual = cloud.models.speaking.find((m) => m.id === cloud.speaking.model)?.voice;

  const save = async (patch: CloudVoicePatch) => {
    setError("");
    try {
      setCloud(await apiFor(machine).setCloudVoice(patch));
      forgetSpeechReady();
    } catch (err) {
      setError((err as RequestError).message);
    }
  };

  return (
    <>
      {!cloud.hasKey && <SettingsRow title="OpenRouter key" hint="Add your key under Cloud above first." />}
      <SettingsRow title="Speech model">
        <Select
          className="align-end"
          label="Cloud speech model"
          value={cloud.speaking.model}
          onChange={(v) => void save({ speaking: { model: v } })}
          options={modelOptions(cloud.models.speaking, cloud.speaking.model)}
        />
      </SettingsRow>
      <SettingsRow title="Voice" hint="One of the model's own voices, by its name on OpenRouter.">
        <input
          className="field mono"
          aria-label="Cloud voice"
          placeholder={usual ?? "voice name"}
          autoComplete="off"
          spellCheck={false}
          value={voice}
          onChange={(e) => setVoice(e.target.value)}
          onBlur={() => voice.trim() !== cloud.speaking.voice && void save({ speaking: { voice: voice.trim() } })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </SettingsRow>
    </>
  );
}
