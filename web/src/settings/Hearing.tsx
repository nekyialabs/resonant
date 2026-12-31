import { apiFor, type CloudVoiceInfo, type CloudVoicePatch } from "../api";
import { useAgentName } from "../agent";
import { forgetSpeechReady } from "../components/SpeakButton";
import type { SpeechModelChoice, VoiceListening } from "../../../server/protocol";
import { Select, type SelectOption } from "../components/ui/Select";
import { modelOptions } from "./CloudVoice";
import { Switch } from "./ext";
import { useSettings } from "./sections";
import { SpeakingGroup } from "./Speaking";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { useMachineSettings } from "./useMachineSettings";
import { heardBy, useSaver, useVoiceSetup, type HeardBy, type VoiceSetup } from "./voiceSetup";
import { UsualRow } from "./Usual";
import { KeysGroup } from "./VoiceKeys";

/**
 * How a machine hears voice notes and speaks, by job: API only at the top, then who hears your
 * voice notes, then who speaks for the agent, and last the keys and the voice server they use.
 */
export function HearingSection() {
  const { machine, machines } = useSettings();
  const name = machines.find((m) => m.id === machine)?.name || "this machine";
  const setup = useVoiceSetup(machine);
  return (
    <>
      <ApiOnlyGroup machine={machine} machineName={name} setup={setup} />
      <HeardGroup machine={machine} machineName={name} setup={setup} />
      <SpeakingGroup machine={machine} machineName={name} setup={setup} />
      <KeysGroup machine={machine} machineName={name} setup={setup} />
      {setup.loadError && <p className="error small">{setup.loadError}</p>}
    </>
  );
}

type GroupProps = { machine: string; machineName: string; setup: VoiceSetup };

/** One switch for everything through APIs: OpenRouter hears, and OpenRouter or ElevenLabs speaks. */
function ApiOnlyGroup({ machine, machineName, setup }: GroupProps) {
  const agent = useAgentName();
  const { busy, error, saved, run } = useSaver();
  const { cloud, speaking } = setup;
  if (setup.old.cloud) return null;
  const voice = speaking?.choice === "elevenlabs" ? "ElevenLabs" : "OpenRouter";
  const hint = !cloud?.hasKey
    ? `Hear and speak through APIs, so ${machineName} runs no speech models. Add an OpenRouter key under Keys first.`
    : cloud.apiOnly
      ? `OpenRouter hears your voice notes and ${voice} speaks for ${agent}. ${machineName} runs no speech models.`
      : `Hear and speak through APIs, so ${machineName} runs no speech models. ElevenLabs stays the voice if you use it.`;
  const flip = (on: boolean) =>
    run("api", async () => {
      setup.setCloud(await apiFor(machine).setCloudVoice({ apiOnly: on }));
      forgetSpeechReady();
      await setup.reload();
    });
  return (
    <>
      <SettingsGroup>
        <SettingsRow title="API only" hint={hint}>
          <Switch checked={Boolean(cloud?.apiOnly)} disabled={!cloud?.hasKey || busy !== ""} label="API only" onChange={(on) => void flip(on)} />
        </SettingsRow>
      </SettingsGroup>
      {(saved || error) && <SavedNote saved={saved} error={error} />}
    </>
  );
}

const HEARD_HINTS: Record<HeardBy, (machine: string, server: string) => string> = {
  here: (machine) => `${machine} hears them itself, with Resonant's built-in hearing.`,
  "voice-server": (machine, server) => `${server} hears them first, on its graphics card. When it's off or slow, ${machine} hears them itself.`,
  cloud: (machine) => `OpenRouter writes them down and listens, asking for providers that keep nothing. Google may still keep what its safety checks flag, for up to 90 days. Your voice leaves ${machine} for it.`,
};

/** Your voice notes: who hears them, how much, and that one's models. */
function HeardGroup({ machine, machineName, setup }: GroupProps) {
  const { settings, error: settingsError, saved: settingsSaved, save: saveSettings } = useMachineSettings(machine);
  const { busy, error, saved, run } = useSaver();
  const { cloud, server } = setup;
  const by = heardBy(cloud, server);
  const serverName = server?.server ?? "The voice server";

  const saveCloud = (patch: CloudVoicePatch) =>
    run("cloud", async () => {
      setup.setCloud(await apiFor(machine).setCloudVoice(patch));
    });

  const choose = (to: HeardBy) =>
    run("by", async () => {
      const api = apiFor(machine);
      if (to === "cloud") {
        setup.setCloud(await api.setCloudVoice({ words: { on: true }, listening: { on: true }, songs: { on: true } }));
        return;
      }
      if (cloud && (cloud.words.on || cloud.listening.on)) setup.setCloud(await api.setCloudVoice({ words: { on: false }, listening: { on: false }, songs: { on: false } }));
      if (server?.connected && server.on !== (to === "voice-server")) setup.setServer(await api.setVoiceServerOn(to === "voice-server"));
    });

  const options: SelectOption[] = [
    { value: "here", label: "This machine" },
    {
      value: "voice-server",
      label: "Voice server",
      disabled: !server?.connected,
      sub: server?.connected ? (server.server ?? undefined) : "connect one under Keys",
    },
    ...(setup.old.cloud ? [] : [{ value: "cloud", label: "OpenRouter", disabled: !cloud?.hasKey, sub: cloud?.hasKey ? undefined : "add a key under Keys" }]),
  ];
  const tooOld = (v: unknown) => settings && v === undefined;

  return (
    <section className="st-group">
      <h3 className="st-group-h">Your voice notes</h3>
      <div className="st-card">
        <SettingsRow title="Heard by" hint={HEARD_HINTS[by](machineName, serverName)}>
          <Select
            className="align-end"
            label="Heard by"
            disabled={(!server && !setup.old.server) || (!cloud && !setup.old.cloud) || busy !== ""}
            value={by}
            onChange={(v) => void choose(v as HeardBy)}
            options={options}
          />
        </SettingsRow>
        <SettingsRow
          title="Voice messages"
          hint={
            tooOld(settings?.voiceListening)
              ? `Update ${machineName}'s Resonant to use this.`
              : "Just the words is quicker, and still measures the voice. Full listening also names the sounds, from the voice and the room around it. Attached audio is always heard in full."
          }
        >
          <Select
            className="align-end"
            label="Voice messages"
            disabled={!settings || settings.voiceListening === undefined}
            value={settings?.voiceListening ?? "words"}
            onChange={(v) => void saveSettings({ voiceListening: v as VoiceListening })}
            options={[
              { value: "words", label: "Just the words" },
              { value: "full", label: "Full listening" },
            ]}
          />
        </SettingsRow>
        {by === "here" && (
          <SettingsRow
            title="Speech to text"
            hint={
              tooOld(settings?.speechModel)
                ? `Update ${machineName}'s Resonant to use this.`
                : speechHint(settings?.speechModels ?? [], settings?.speechStatus ?? null)
            }
          >
            <Select
              className="align-end"
              label="Speech to text model"
              disabled={!settings || settings.speechModel === undefined}
              value={settings?.speechModel ?? "auto"}
              onChange={(v) => void saveSettings({ speechModel: v })}
              options={speechOptions(settings?.speechModels ?? [])}
            />
          </SettingsRow>
        )}
        {by === "cloud" && cloud && <CloudHearingRows machineName={machineName} cloud={cloud} busy={busy !== ""} save={saveCloud} />}
        {settings?.tellVoicesApart !== undefined && (
          <SettingsRow
            title="Tell voices apart"
            hint={`When more than one person talks in a recording, marks whose words are whose, as voice 1 and voice 2, never by name. ${machineName} works it out itself, without a graphics card, and keeps nothing about a voice. It adds a few seconds for each minute, and fetches about 36 MB first.`}
          >
            <Switch checked={settings.tellVoicesApart} label="Tell voices apart" onChange={(on) => void saveSettings({ tellVoicesApart: on })} />
          </SettingsRow>
        )}
        <UsualRow machine={machine} machineName={machineName} />
      </div>
      <SavedNote saved={saved || settingsSaved} error={error || settingsError} />
    </section>
  );
}

/** Heard by OpenRouter: the speech to text model, the listening model (or none), and a fallback. */
function CloudHearingRows({
  machineName,
  cloud,
  busy,
  save,
}: {
  machineName: string;
  cloud: CloudVoiceInfo;
  busy: boolean;
  save: (patch: CloudVoicePatch) => Promise<boolean>;
}) {
  const minutes = Math.round(cloud.listening.maxSeconds / 60);
  return (
    <>
      <SettingsRow title="Speech to text" hint="Writes down what was said, with times for each word, so pace and pauses are still measured here.">
        <Select
          className="align-end"
          label="OpenRouter speech to text model"
          disabled={busy}
          value={cloud.words.model}
          onChange={(v) => void save({ words: { model: v } })}
          options={modelOptions(cloud.models.words, cloud.words.model)}
        />
      </SettingsRow>
      <SettingsRow
        title="How it sounded"
        hint={`The voice, what was around it and the sounds, as observations, not verdicts. At most the first ${minutes} minutes are sent.`}
      >
        <Select
          className="align-end"
          label="OpenRouter listening model"
          disabled={busy}
          value={cloud.listening.on ? cloud.listening.model : ""}
          onChange={(v) => void save(v ? { listening: { on: true, model: v } } : { listening: { on: false } })}
          options={[...modelOptions(cloud.models.listening, cloud.listening.model), { value: "", label: "Don't listen" }]}
        />
      </SettingsRow>
      {cloud.listening.on && cloud.songs && (
        <SettingsRow
          title="Songs"
          hint={`Hears music a second time, whole, and says what each part sounds like. ${machineName} measures the tempo, key and timing itself.`}
        >
          <Select
            className="align-end"
            label="OpenRouter song model"
            disabled={busy}
            value={cloud.songs.on ? cloud.songs.model : ""}
            onChange={(v) => void save(v ? { songs: { on: true, model: v } } : { songs: { on: false } })}
            options={[...modelOptions(cloud.models.songs, cloud.songs.model), { value: "", label: "Don't hear songs twice" }]}
          />
        </SettingsRow>
      )}
      <SettingsRow title="Hear here too" hint={`When OpenRouter misses, ${machineName} hears the note itself. Off: the note says OpenRouter couldn't.`}>
        <Switch checked={cloud.hereToo !== false} disabled={busy} label="Hear here too when OpenRouter misses" onChange={(on) => void save({ hereToo: on })} />
      </SettingsRow>
    </>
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
