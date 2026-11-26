import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { apiFor, type UsageOverview } from "../api";
import { useSettings } from "./sections";
import { SettingsGroup, SettingsRow } from "./ui";

const usd = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: n < 10 ? 2 : 0 });
const replies = (n: number) => `${n.toLocaleString()} ${n === 1 ? "reply" : "replies"}`;
const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** The last 30 days on a machine, in short. The Usage page has the rest. */
export function UsageSection() {
  const { machine, machines, openView } = useSettings();
  const [data, setData] = useState<UsageOverview | null>(null);
  const [error, setError] = useState("");
  const name = machines.find((m) => m.id === machine)?.name || "this machine";

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError("");
    apiFor(machine)
      .usageOverview(30)
      .then((d) => !cancelled && setData(d))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [machine]);

  const t = data?.total;
  return (
    <>
      <p className="st-lead">
        What sessions on {name} used in the last 30 days. Costs are what the same tokens would cost on the API; a subscription bills differently. Open Usage for each session.
      </p>
      <SettingsGroup
        title={
          <>
            Last 30 days
            <button className="btn xs muted st-open" onClick={() => openView("usage", machine)}>
              Open Usage
              <ArrowUpRight size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </>
        }
      >
        <SettingsRow title="API value" hint={t ? replies(t.messages) : undefined}>
          <span className="st-value">{t ? usd(t.costUsd) : error ? "—" : "…"}</span>
        </SettingsRow>
        <SettingsRow title="Tokens" hint={t ? `${tokens(t.cacheRead)} read from cache, ${tokens(t.cacheWrite5m + t.cacheWrite1h)} written to it` : undefined}>
          <span className="st-value">{t ? `${tokens(t.input)} in · ${tokens(t.output)} out` : "…"}</span>
        </SettingsRow>
      </SettingsGroup>
      {error && <p className="error small">{error}</p>}
    </>
  );
}
