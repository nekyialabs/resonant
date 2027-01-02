import { useEffect, useState } from "react";
import { apiFor } from "../api";
import type { ClodSettings, ContextNoteMode, HudSwitches } from "../../../server/protocol";
import { Select, type SelectOption } from "../components/ui/Select";
import { ago } from "../time";
import { Switch } from "./ext";
import { useSettings } from "./sections";
import { SettingsRow } from "./ui";

// Settings › General › the HUD: the glance around the room the agent gets with a message
// (server/hud.ts), a switch for each line, and the last one it read.

const WINDOW_OPTIONS: SelectOption[] = [
  { value: "half", label: "Once it's past half" },
  { value: "always", label: "With every message" },
  { value: "off", label: "Only when it asks" },
];

export function HudGroup({
  machine,
  machineName,
  agent,
  settings,
  save,
}: {
  machine: string;
  machineName: string;
  agent: string;
  settings: ClodSettings | null;
  save: (patch: Record<string, unknown>) => Promise<unknown>;
}) {
  const { show } = useSettings();
  const old = Boolean(settings && !settings.hud);
  const line = (part: keyof HudSwitches, title: string, hint: string) => (
    <SettingsRow title={title} hint={hint}>
      <Switch label={title} checked={settings?.hud?.[part] ?? true} disabled={!settings} onChange={(on) => void save({ hud: { [part]: on } })} />
    </SettingsRow>
  );
  return (
    <section className="st-group">
      <h3 className="st-group-h">{agent}'s HUD</h3>
      <p className="st-note">
        {old
          ? `Update ${machineName}'s Resonant to use this.`
          : `A glance around the room that comes with your message and only ${agent} sees: whole when you come back after an hour, then only what changed.`}
      </p>
      {!old && (
        <div className="st-card">
          <LatestHud machine={machine} agent={agent} />
          {line("time", "The time and where you are", `How long since you last talked, phone or computer, and whether a reply will ring your phone when a routine wakes ${agent}.`)}
          {line("them", "How you are", "What you set on your card on Home in the last day.")}
          {line("from", "What you left", "Your reactions, notes on Home, slips, hearts and stickers.")}
          <SettingsRow title={`How ${agent} looks on Home`} hint="The orb, room and words you see there, and a soft nudge when they've gone old.">
            <Switch label={`How ${agent} looks on Home`} checked={settings?.homeNote ?? true} disabled={!settings} onChange={(on) => void save({ homeNote: on })} />
          </SettingsRow>
          {line("coming", "What's coming up", "Countdowns and pet dates this week, and the next routine.")}
          {line("mods", "What the mods say", "The status lines you see under the message box.")}
          {line("reach", "What's in reach", "A voice note, a GIF, a reaction, Home, Keep: what works right now, the longest unused first.")}
          <SettingsRow title="How full the context window is" hint="And how much room is left before Claude Code compacts.">
            <Select
              className="align-end"
              label="When to say how full the context window is"
              disabled={!settings}
              value={settings?.contextNote ?? "half"}
              onChange={(v) => void save({ contextNote: v as ContextNoteMode })}
              options={WINDOW_OPTIONS}
            />
          </SettingsRow>
          <SettingsRow
            title="The day in Keep"
            hint={
              <>
                It comes along while Keep's Ledger is on.{" "}
                <button type="button" className="st-link" onClick={() => show("keep")}>
                  Change it in Keep
                </button>
              </>
            }
          />
        </div>
      )}
    </section>
  );
}

/** A HUD's lines without the tag around them. */
const lines = (text: string): string[] =>
  text
    .split("\n")
    .filter((l) => l && !/^<\/?resonant-hud>$/.test(l))
    .map((l) => l.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));

/** The last HUD the agent read on this machine, or what one would say now. */
function LatestHud({ machine, agent }: { machine: string; agent: string }) {
  const [open, setOpen] = useState(false);
  const [hud, setHud] = useState<{ text: string; at?: string } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setOpen(false);
  }, [machine]);

  useEffect(() => {
    if (!open) return;
    let gone = false;
    setHud(null);
    setError("");
    apiFor(machine)
      .hud()
      .then((r) => !gone && setHud(r))
      .catch((e: Error) => !gone && setError(e.message));
    return () => {
      gone = true;
    };
  }, [open, machine]);

  return (
    <>
      <SettingsRow
        title="The latest one"
        hint={
          <button type="button" className="st-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? "Hide it" : `See what ${agent} saw`}
          </button>
        }
      />
      {open && (
        <div className="st-orientation">
          {error ? (
            <p className="error small">{error}</p>
          ) : !hud ? (
            <p className="st-note">Loading…</p>
          ) : (
            <>
              <p className="st-note">{!hud.text ? "Nothing: every line is off." : !hud.at ? `${agent} hasn't had one yet. Now it would say:` : `From ${ago(Date.parse(hud.at))}.`}</p>
              <pre>
                {lines(hud.text).map((l, i) => (
                  <span key={i} className="hud-line">
                    {l + "\n"}
                  </span>
                ))}
              </pre>
            </>
          )}
        </div>
      )}
    </>
  );
}
