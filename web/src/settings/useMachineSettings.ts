import { useCallback, useEffect, useState } from "react";
import { apiFor, type ClodSettings } from "../api";

/** One machine's Resonant settings, and saving a change to them. */
export function useMachineSettings(machine: string) {
  const [settings, setSettings] = useState<ClodSettings | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSettings(null);
    setError("");
    apiFor(machine)
      .settings()
      .then((s) => !cancelled && setSettings(s))
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [machine]);

  const save = useCallback(
    async (patch: Record<string, unknown>) => {
      setError("");
      setSaved(false);
      try {
        setSettings(await apiFor(machine).updateSettings(patch));
        setSaved(true);
        window.setTimeout(() => setSaved(false), 1600);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [machine],
  );

  return { settings, error, saved, save };
}
