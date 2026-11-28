import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAgentName } from "../agent";
import { keepFor, type KeepSettings } from "../keep-api";
import { Switch } from "./ext";
import { useSettings } from "./sections";
import { SavedNote, SettingsGroup, SettingsRow } from "./ui";

const SHELVES = [
  { id: "ledger", title: "Ledger", hint: "Care, routines, the day's doors, wins and true things, slips and wants, the tally, rules, cycle, pet, counts, and the weekly question." },
  { id: "shelf", title: "Shelf", hint: "Things enjoyed together: films and series, books, songs sent, recipes, and a for-fun list." },
  { id: "stickers", title: "Sticker book", hint: "Stickers given to each other with the reason why, a week to a page, and colouring pages the agent draws for you to colour in." },
];

/**
 * Keep on one machine: on or off, which shelves it shows, and its records out to a file and back.
 * Each machine's Keep lives on that machine; this sets it from any of your Clods.
 */
export function KeepSection() {
  const { machine, machines } = useSettings();
  const name = machines.find((m) => m.id === machine)?.name || "this machine";
  const [state, setState] = useState<KeepSettings | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const keepApi = useMemo(() => keepFor(machine), [machine]);
  const here = useAgentName();
  const agent = machines.find((m) => m.id === machine)?.agentName || here;

  const load = useCallback(() => {
    setState(null);
    setError("");
    keepApi
      .settings()
      .then(setState)
      .catch((err: Error) => setError(err.message));
  }, [keepApi]);
  useEffect(load, [load]);

  const save = async (patch: Partial<KeepSettings>) => {
    setError("");
    try {
      setState(await keepApi.setSettings(patch));
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const importFile = async (f: File) => {
    setError("");
    setImported(null);
    try {
      const { imported } = await keepApi.importBundle(JSON.parse(await f.text()));
      const added = imported.reduce((a, x) => a + x.added, 0);
      const kept = imported.reduce((a, x) => a + x.kept, 0);
      const left = imported.flatMap((x) => x.skipped);
      const leftOut = left.length ? ` ${left.length} left out, as Keep keeps one of each a day: ${left.slice(0, 3).map((s) => s.why).join("; ")}${left.length > 3 ? "; …" : ""}.` : "";
      setImported(`${added} record${added === 1 ? "" : "s"} came in.${kept ? ` ${kept} were here already and stayed as they are.` : ""}${leftOut}`);
    } catch (err) {
      setError(err instanceof SyntaxError ? "That file isn't a Keep export." : (err as Error).message);
    }
  };

  return (
    <>
      <p className="st-lead">
        Keep is a third page beside Home and Command, for the records the two of you keep together: the Ledger first. It lives on {name}'s disk and is never
        copied to another machine, though any of your Clods can open it.
      </p>
      <SettingsGroup>
        <SettingsRow title={`Keep on ${name}`} hint="Off unless you turn it on. Turning it off hides this machine's Keep and its sessions' keep tools; nothing is deleted.">
          <Switch label={`Keep on ${name}`} checked={Boolean(state?.on)} disabled={!state} onChange={(on) => void save({ on })} />
        </SettingsRow>
        {SHELVES.map(({ id, title, hint }) => (
          <SettingsRow key={id} title={title} hint={hint}>
            <Switch
              label={`Show the ${title}`}
              checked={Boolean(state?.shelves.includes(id))}
              disabled={!state?.on}
              onChange={(on) => void save({ shelves: on ? [...(state?.shelves ?? []), id] : (state?.shelves ?? []).filter((x) => x !== id) })}
            />
          </SettingsRow>
        ))}
        <SettingsRow
          title={`Tell ${agent} about the day`}
          hint={`With each of your messages, ${agent} also reads a line you don't see on where the day stands in the Ledger: doors ticked and still open, routines, anything owed, and whether each of you has written a win and a true thing.`}
        >
          <Switch label={`Tell ${agent} about the day`} checked={Boolean(state?.on && state.note && state.shelves.includes("ledger"))} disabled={!state?.on || !state.shelves.includes("ledger")} onChange={(note) => void save({ note })} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Out and back in">
        <SettingsRow title="Export" hint="Everything in Keep as one plain JSON file. On the machine itself, npm run keep -- export <folder> writes one file per part.">
          <a className="btn sm" href={keepApi.exportUrl} download aria-disabled={!state?.on} onClick={(e) => !state?.on && e.preventDefault()}>
            Download
          </a>
        </SettingsRow>
        <SettingsRow title="Import" hint="Reads an export back in. Records already here stay as they are; only new ones are added.">
          <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} />
          <button className="btn sm" disabled={!state?.on} onClick={() => file.current?.click()}>
            Choose file
          </button>
        </SettingsRow>
      </SettingsGroup>
      {imported && <p className="st-note">{imported}</p>}
      <SavedNote saved={saved} error={error} />
    </>
  );
}
