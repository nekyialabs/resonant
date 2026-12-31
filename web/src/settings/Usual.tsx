import { useEffect, useState } from "react";
import type { UsualInfo } from "../../../server/protocol";
import { apiFor } from "../api";
import { useAgentName } from "../agent";
import { Switch } from "./ext";
import { SettingsRow } from "./ui";

// Settings › Hearing › Your voice notes › Your usual (server/usual.ts): off until switched on, with
// how much it has learnt, and a button to forget it all.

/** Where it stands: "Learning: 2 of 5." or "Goes by your last 23 voice messages." */
function standing(u: UsualInfo): string {
  if (u.on && u.notes < u.enough) return ` Learning: ${u.notes} of ${u.enough} voice messages.`;
  if (u.on) return ` It goes by your last ${u.notes} voice messages.`;
  return u.notes ? " Off, with the numbers it had still kept." : "";
}

export function UsualRow({ machine, machineName }: { machine: string; machineName: string }) {
  const agent = useAgentName();
  const [info, setInfo] = useState<UsualInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let gone = false;
    setInfo(null);
    setError("");
    // An older Resonant doesn't have it: then there's no row.
    apiFor(machine)
      .usual()
      .then((u) => !gone && setInfo(u))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [machine]);

  if (!info) return null;
  const change = async (to: () => Promise<UsualInfo>) => {
    setBusy(true);
    setError("");
    try {
      setInfo(await to());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsRow
      title="Your usual"
      hint={
        <>
          {`Tells ${agent} when your pace, pauses, pitch or length differ from your other voice messages, and never what it means. Only the numbers are kept, on ${machineName}.`}
          <span role="status">{standing(info)}</span>
          {error && <span className="error"> {error}</span>}
        </>
      }
    >
      {info.notes > 0 && (
        <button
          type="button"
          className="btn sm muted"
          aria-label="Forget your usual"
          disabled={busy}
          onClick={() => void change(() => apiFor(machine).forgetUsual())}
        >
          Forget
        </button>
      )}
      <Switch checked={info.on} disabled={busy} label="Your usual" onChange={(on) => void change(() => apiFor(machine).setUsual(on))} />
    </SettingsRow>
  );
}
