import { useSettings } from "./sections";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";
import { useMachineSettings } from "./useMachineSettings";

/** Mods and plugins on a machine: whether their panes show, and extra folders loaded. */
export function ModsSection() {
  const { machine } = useSettings();
  const { settings, error, saved, save } = useMachineSettings(machine);

  return (
    <>
      <p className="st-lead">Plugins and mods installed in Claude Code load in every session on this machine.</p>
      <SettingsGroup>
        <SettingsRow
          title="Mod panes in the side panel"
          hint="A pane a mod opens becomes a tab in the side panel. This uses an internal part of the Agent SDK, so a Claude Code update could break it. Sessions opened after a change follow it."
        >
          <label className="switch">
            <input type="checkbox" role="switch" disabled={!settings} checked={settings?.modPanes ?? false} onChange={(e) => save({ modPanes: e.target.checked })} />
            <span aria-hidden="true" />
            <span className="sr-only">Mod panes</span>
          </label>
        </SettingsRow>
        <SettingsRow
          title="Extra plugin folders"
          hint={
            settings?.pluginDirs.length ? (
              <span className="st-paths">
                {settings.pluginDirs.map((d) => (
                  <code key={d}>{d}</code>
                ))}
              </span>
            ) : (
              <>
                None. Set <code>CLOD_PLUGIN_DIRS</code> in that machine's <code>.env</code> to load a mod you're writing.
              </>
            )
          }
        />
      </SettingsGroup>
      <SavedNote saved={saved} error={error} />
    </>
  );
}
