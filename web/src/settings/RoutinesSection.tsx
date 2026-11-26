import { useCallback, useEffect, useState } from "react";
import { AlarmClock, ArrowUpRight, Eye, Repeat } from "lucide-react";
import { routinesFor, type RoutinesOverview, type Routine } from "../routines-api";
import { describeSchedule } from "../components/Routines";
import { useSettings } from "./sections";

const ICON = { cron: Repeat, once: AlarmClock, when: Eye };

/** A machine's routines, timers and watchers at a glance, with each one's on/off switch. */
export function RoutinesSection() {
  const { machine, machines, openView } = useSettings();
  const [data, setData] = useState<RoutinesOverview | null>(null);
  const [error, setError] = useState("");
  const api = routinesFor(machine);
  const name = machines.find((m) => m.id === machine)?.name || "this machine";

  const load = useCallback(() => {
    routinesFor(machine)
      .list()
      .then((d) => {
        setData(d);
        setError("");
      })
      .catch((err: Error) => setError(err.message));
  }, [machine]);
  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  const toggle = (r: Routine) =>
    api
      .update(r.id, { enabled: !r.enabled })
      .then(load)
      .catch((err: Error) => setError(err.message));

  const live = data?.routines.filter((r) => !r.done) ?? [];
  const on = live.filter((r) => r.enabled).length;

  return (
    <>
      <p className="st-lead">
        Routines, timers and watchers run on the machine they belong to, so they keep going when this page is closed. Times on {name} are in{" "}
        {data?.timeZone ?? "its time zone"}.
      </p>
      <section className="st-group">
        <h3 className="st-group-h">
          {data ? (live.length ? `${on} of ${live.length} on` : "None yet") : error ? "" : "Loading…"}
          <button className="btn xs muted st-open" onClick={() => openView("routines", machine)}>
            Open Routines
            <ArrowUpRight size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </h3>
        {live.length > 0 && (
          <ul className="st-card st-list">
            {live.map((r) => {
              const Icon = ICON[r.schedule.kind];
              return (
                <li key={r.id} className="st-row">
                  <Icon className="st-row-ic" size={15} strokeWidth={1.75} aria-hidden="true" />
                  <div className="st-row-text">
                    <div className="st-row-title">{r.name}</div>
                    <div className="st-row-hint">
                      {describeSchedule(r.schedule)}
                      {r.enabled && r.nextRun ? ` · next ${new Date(r.nextRun).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                      {r.waitingReason ? ` · waiting: ${r.waitingReason}` : ""}
                    </div>
                  </div>
                  <label className="switch">
                    <input type="checkbox" role="switch" checked={r.enabled} onChange={() => toggle(r)} />
                    <span aria-hidden="true" />
                    <span className="sr-only">{r.enabled ? `Pause ${r.name}` : `Turn on ${r.name}`}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {error && <p className="error small">{error}</p>}
    </>
  );
}
