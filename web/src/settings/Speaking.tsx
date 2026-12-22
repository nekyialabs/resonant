import { useEffect, useRef, useState } from "react";
import { apiFor, type CloudVoicePatch, type SpeakingInfo } from "../api";
import { useAgentName } from "../agent";
import { forgetSpeechReady } from "../components/SpeakButton";
import { Select } from "../components/ui/Select";
import { modelOptions } from "./CloudVoice";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { useSaver, type VoiceSetup } from "./voiceSetup";

// Settings › Hearing › Speaking: who speaks the agent's words, for Play under a reply and the
// voice notes the agent sends. One choice for both: the voice server, ElevenLabs, OpenRouter, or
// off. The keys themselves live under Keys (VoiceKeys.tsx); here are only the voice and model.

const CHOICE_HINTS: Record<SpeakingInfo["choice"], (agent: string) => string> = {
  off: (agent) => `No Play button under replies, and ${agent} can't send voice notes.`,
  "voice-server": (agent) => `${agent}'s voice comes from the voice set up on your voice server. Free, and it stays on your computers.`,
  elevenlabs: () => "Uses your own ElevenLabs account: its voices, your key, your credits.",
  cloud: () => "A speech model on OpenRouter, with your own key. The words leave this machine.",
};

export function SpeakingGroup({ machine, machineName, setup }: { machine: string; machineName: string; setup: VoiceSetup }) {
  const agent = useAgentName();
  const { busy, error, saved, run } = useSaver();
  const { speaking: info, cloud } = setup;
  const [voiceId, setVoiceId] = useState("");
  const [cloudVoice, setCloudVoice] = useState("");
  const sample = useRef<HTMLAudioElement | null>(null);

  useEffect(() => setVoiceId(info?.elevenlabs.voiceId ?? ""), [info?.elevenlabs.voiceId]);
  useEffect(() => setCloudVoice(cloud?.speaking.voice ?? ""), [cloud?.speaking.voice]);
  useEffect(() => () => sample.current?.pause(), [machine]);

  const save = (patch: Parameters<ReturnType<typeof apiFor>["setSpeaking"]>[0]) =>
    run("save", async () => {
      setup.setSpeaking(await apiFor(machine).setSpeaking(patch));
      forgetSpeechReady();
      // API only counts the voice too.
      if (patch.choice) await setup.reload();
    });
  const saveCloud = (patch: CloudVoicePatch) =>
    run("save", async () => {
      setup.setCloud(await apiFor(machine).setCloudVoice(patch));
      forgetSpeechReady();
    });

  const tryIt = () =>
    run(
      "try",
      async () => {
        const blob = await apiFor(machine).speak(`Hello, it's ${agent}. This is how I sound when you press play.`);
        sample.current?.pause();
        const a = new Audio(URL.createObjectURL(blob));
        a.onended = () => URL.revokeObjectURL(a.src);
        sample.current = a;
        await a.play();
      },
      false,
    );

  if (setup.old.speaking) {
    return (
      <SettingsGroup title="Speaking">
        <SettingsRow title="Speaking" hint={`Update ${machineName}'s Resonant to use this.`} />
      </SettingsGroup>
    );
  }

  const choice = info?.choice ?? "voice-server";
  const el = info?.elevenlabs;
  const ready = choice === "voice-server" || (choice === "cloud" && cloud?.hasKey) || (choice === "elevenlabs" && el?.hasKey && el.voiceId);
  const needsKey = (choice === "elevenlabs" && el && !el.hasKey) || (choice === "cloud" && cloud && !cloud.hasKey);
  const usual = cloud?.models.speaking.find((m) => m.id === cloud.speaking.model)?.voice;
  return (
    <section className="st-group">
      <h3 className="st-group-h">Speaking</h3>
      <p className="st-note">
        How {agent} sounds when you press Play under a reply, and in the voice notes {agent} sends you.
      </p>
      <div className="st-card">
        <SettingsRow title="Voice" hint={`${CHOICE_HINTS[choice](agent)}${needsKey ? " Add the key under Keys." : ""}`}>
          <Select
            className="align-end"
            label="Who speaks"
            disabled={!info || busy !== ""}
            value={choice}
            onChange={(v) => void save({ choice: v as SpeakingInfo["choice"] })}
            options={[
              { value: "voice-server", label: "Voice server" },
              { value: "elevenlabs", label: "ElevenLabs" },
              ...(cloud || choice === "cloud" ? [{ value: "cloud", label: "OpenRouter" }] : []),
              { value: "off", label: "Off" },
            ]}
          />
        </SettingsRow>
        {choice === "elevenlabs" && el && (
          <>
            <SettingsRow title="Voice id" hint="In ElevenLabs, open the voice under Voices and copy its ID.">
              <input
                className="field mono"
                aria-label="ElevenLabs voice id"
                placeholder="21m00Tcm4TlvDq8ikWAM"
                autoComplete="off"
                spellCheck={false}
                value={voiceId}
                onChange={(e) => setVoiceId(e.target.value)}
                onBlur={() => voiceId.trim() !== el.voiceId && void save({ elevenlabs: { voiceId: voiceId.trim() } })}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </SettingsRow>
            <SettingsRow title="Model">
              <Select
                className="align-end"
                label="ElevenLabs model"
                disabled={busy !== ""}
                value={el.model}
                onChange={(v) => void save({ elevenlabs: { model: v } })}
                options={(info?.elevenlabsModels ?? []).map((m) => ({ value: m.id, label: m.label }))}
              />
            </SettingsRow>
          </>
        )}
        {choice === "cloud" && cloud && (
          <>
            <SettingsRow title="Model">
              <Select
                className="align-end"
                label="OpenRouter speech model"
                disabled={busy !== ""}
                value={cloud.speaking.model}
                onChange={(v) => void saveCloud({ speaking: { model: v } })}
                options={modelOptions(cloud.models.speaking, cloud.speaking.model)}
              />
            </SettingsRow>
            <SettingsRow title="Voice name" hint="One of the model's own voices, by its name on OpenRouter.">
              <input
                className="field mono"
                aria-label="OpenRouter voice"
                placeholder={usual ?? "voice name"}
                autoComplete="off"
                spellCheck={false}
                value={cloudVoice}
                onChange={(e) => setCloudVoice(e.target.value)}
                onBlur={() => cloudVoice.trim() !== cloud.speaking.voice && void saveCloud({ speaking: { voice: cloudVoice.trim() } })}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </SettingsRow>
          </>
        )}
        {choice !== "off" && (
          <div className="st-row vs-acts">
            <button type="button" className="btn sm" disabled={!ready || busy !== ""} onClick={() => void tryIt()}>
              {busy === "try" ? "Making it…" : "Try the voice"}
            </button>
          </div>
        )}
      </div>
      <SavedNote saved={saved} error={error} />
    </section>
  );
}
