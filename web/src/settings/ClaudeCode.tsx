import { useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { apiFor, type MachineInfo, type VersionInfo } from "../api";
import { useSettings } from "./sections";
import { SettingsGroup, SettingsRow } from "./ui";
import { newer, useVersions, type VersionState } from "./versions";

// Which Claude Code each machine runs, and updating it.
//
// Resonant drives Claude Code through the Agent SDK, which carries its own copy. The `claude`
// command in a terminal (and tmux) is a separate install with its own updates, so each
// machine shows both.

export function ClaudeCodeSection() {
  const { machines } = useSettings();
  const online = machines.filter((m) => m.online);
  const v = useVersions(machines);
  const [checking, setChecking] = useState(false);

  return (
    <>
      <p className="st-lead">
        Resonant has its own built-in Claude Code. The <code>claude</code> command in your terminal is a separate install, so each machine lists both.
      </p>
      {online.map((m) => (
        <MachineVersions key={m.id} machine={m} state={v.state[m.id]} onReload={() => v.load(m.id)} onRestart={() => v.expectRestart(m.id)} />
      ))}
      {machines.some((m) => !m.online) && (
        <p className="st-note">
          {machines
            .filter((m) => !m.online)
            .map((m) => m.name)
            .join(", ")}{" "}
          {machines.filter((m) => !m.online).length === 1 ? "is" : "are"} offline, so not shown.
        </p>
      )}
      <div>
        <button
          className="btn sm muted"
          disabled={checking}
          onClick={() => {
            setChecking(true);
            void v.reload().finally(() => setChecking(false));
          }}
        >
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" className={checking ? "spin" : ""} />
          Check again
        </button>
      </div>
    </>
  );
}

function MachineVersions({ machine, state, onReload, onRestart }: { machine: MachineInfo; state?: VersionState; onReload: () => void; onRestart: () => void }) {
  const [error, setError] = useState("");
  const info = state?.info ?? null;
  const job = info?.job ?? null;
  const running = job?.state === "running";

  const update = async (target: "cli" | "builtin" | "repo", force = false) => {
    setError("");
    try {
      if (target !== "cli" && info?.canRestart) onRestart();
      await apiFor(machine.id).updateClaude(target, force);
      onReload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const title = (
    <>
      {machine.name || "This computer"}
      {machine.local && <span className="machine-tag">this one</span>}
    </>
  );

  if (!info) {
    return (
      <SettingsGroup title={title}>
        <SettingsRow title={state?.error ? `Couldn't ask it: ${state.error}` : "Checking…"} />
      </SettingsGroup>
    );
  }

  return (
    <SettingsGroup title={title}>
      <SettingsRow
        title={<VersionLine label="Built into Resonant" current={info.builtin.version} latest={info.builtin.latest} />}
        hint={builtinHint(info)}
      >
        {info.builtin.source === "update" && (
          <button className="btn sm muted" disabled={running || state?.restarting || info.busy} onClick={() => update("repo")}>
            Use the repository's version
          </button>
        )}
        {newer(info.builtin.latest, info.builtin.version) && (
          <button className="btn sm primary" disabled={running || state?.restarting || info.busy} onClick={() => update("builtin")}>
            Update
          </button>
        )}
      </SettingsRow>
      <SettingsRow
        title={<VersionLine label={<>In the terminal</>} current={info.cli.version} latest={info.cli.latest} missing="Not installed" />}
      >
        {info.cli.version && newer(info.cli.latest, info.cli.version) && (
          <button className="btn sm" disabled={running} onClick={() => update("cli")}>
            Update
          </button>
        )}
      </SettingsRow>
      {(job || state?.restarting || error) && (
        <div className="st-job">
          <p className={`st-job-state ${job?.state === "failed" || error ? "bad" : ""}`} role="status">
            {error ||
              (state?.restarting && job?.state !== "running"
                ? "Restarting Resonant. This page reconnects by itself."
                : job?.state === "running"
                  ? job.target === "repo"
                  ? "Going back to the repository's version…"
                  : `Updating ${job.target === "cli" ? "the terminal's Claude Code" : "Resonant's Claude Code"}…`
                  : job?.state === "done"
                    ? job.target === "repo"
                      ? "Back on the repository's version."
                      : "Updated."
                    : job?.modPanesAtRisk?.length
                      ? "Kept the current version: the new one may break mod panes. See the output."
                      : "The update didn't finish, so nothing changed. See the output.")}
          </p>
          {job?.state === "failed" && job.target === "builtin" && job.modPanesAtRisk?.length ? (
            <div>
              <button className="btn sm" disabled={state?.restarting || info.busy} onClick={() => update("builtin", true)}>
                Update anyway
              </button>
            </div>
          ) : null}
          {job && (
            <details open={job.state !== "done"}>
              <summary>Output</summary>
              <pre>{job.output}</pre>
            </details>
          )}
        </div>
      )}
      <SettingsRow title="Resonant" hint={`Version ${info.clod.version}${info.clod.commit ? `, commit ${info.clod.commit}` : ""}`} />
    </SettingsGroup>
  );
}

function builtinHint(info: VersionInfo) {
  const note = info.builtin.note ? ` ${info.builtin.note}` : "";
  return builtinStatus(info) + note;
}

function builtinStatus(info: VersionInfo) {
  const sdk =
    info.builtin.source === "update"
      ? `Agent SDK ${info.builtin.sdk}, updated from here. Deploys keep it until the repository catches up${info.builtin.repo ? ` (it names ${info.builtin.repo})` : ""}.`
      : `Agent SDK ${info.builtin.sdk}.`;
  if (!newer(info.builtin.latest, info.builtin.version)) return sdk;
  if (info.busy) return `${sdk} Updating restarts Resonant, so it waits for the working session to finish.`;
  if (!info.canRestart) return `${sdk} Restart Resonant yourself afterwards (it isn't under PM2 here).`;
  return `${sdk} Updating tests the new version, then restarts Resonant.`;
}

function VersionLine({ label, current, latest, missing = "Unknown" }: { label: ReactNode; current: string | null; latest: string | null; missing?: string }) {
  const behind = newer(latest, current);
  return (
    <span className="st-ver">
      <span>{label}</span>
      <span className="st-ver-num">{current ?? missing}</span>
      {behind && <span className="st-ver-new">{latest} is out</span>}
      {current && latest && !behind && <span className="st-ver-ok">latest</span>}
    </span>
  );
}
