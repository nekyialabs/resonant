import { useEffect, useMemo, useState } from "react";
import { toast } from "./ui/toast";
import { KeepShelf } from "./KeepShelf";
import { KeepStickers } from "./KeepStickers";
import { Ledger } from "./KeepLedger";
import { KeepOfflineLines } from "./KeepOffline";
import type { Socket } from "./keep-ui";
import { useKeep, keepFor, KeepContext } from "../keep-api";

// Keep: the records the two of you keep together, on this machine. Its first shelf is the
// Ledger, laid out as a day rather than a dashboard: today first (care, what's still open, how
// it feels, the day's pages), then one line for this week, then the rest of the Ledger folded
// into a list that opens in a sheet. Dark glass for the house; warm paper for anything one of
// you wrote to the other. Amber is the agent, lavender is you, green is what's shared.
//
// This file is the page frame: which machine's Keep, and which shelf. Each shelf has its own:
//   KeepLedger.tsx   the Ledger, a day at a time; its parts are KeepToday.tsx (slips, wants,
//                    care), KeepOpen.tsx (routines and doors), KeepPages.tsx (how today is,
//                    the day's pages, the week) and KeepRest.tsx (tally, cycle, pet, rules,
//                    counts), sharing keep-ledger-ui.tsx
//   KeepShelf.tsx    the Shelf
//   KeepStickers.tsx the Sticker book

/** One machine's Keep, read from that machine wherever this page is (its records stay there). */
export function KeepView({ machine, socket, machineName, onSettings }: { machine: string; socket: Socket; machineName: string; onSettings: () => void }) {
  const api = useMemo(() => keepFor(machine, machineName), [machine, machineName]);
  return (
    <KeepContext.Provider value={api}>
      <KeepOfflineLines machine={machine} socket={socket} />
      <Shelves socket={socket} machineName={machineName} onSettings={onSettings} />
    </KeepContext.Provider>
  );
}

const SHELF_NAMES: Record<string, string> = { ledger: "Ledger", shelf: "Shelf", stickers: "Sticker book" };
const SHELF_KEY = "clod-keep-shelf";

/** Keep's shelves (each on or off in Settings › Keep), one at a time, with a quiet switch when there's more than one. */
function Shelves({ socket, machineName, onSettings }: { socket: Socket; machineName: string; onSettings: () => void }) {
  const keepApi = useKeep();
  const [state, setState] = useState<{ on: boolean; shelves: string[] } | { error: string } | null>(null);
  const [turning, setTurning] = useState(false);
  const [pick, setPick] = useState<string>(() => {
    try {
      return localStorage.getItem(SHELF_KEY) ?? "ledger";
    } catch {
      return "ledger";
    }
  });
  useEffect(() => {
    const load = () =>
      keepApi
        .settings()
        .then(setState)
        .catch((err: Error) => setState({ error: err.message }));
    void load();
    return socket.on((msg) => (msg.type === "home_changed" || msg.type === "keep_changed") && void load());
  }, [socket, keepApi]);
  if (!state) return null;
  if ("error" in state)
    return (
      <div className="kp">
        <h1 className="kp-greet">Keep on {machineName}.</h1>
        <p className="kp-plain">
          {machineName}'s Keep couldn't be opened: {state.error} If {machineName} runs an older Resonant, it needs updating before its Keep can be opened from here.
        </p>
      </div>
    );
  if (!state.on)
    return (
      <div className="kp">
        <h1 className="kp-greet">Keep is off on {machineName}.</h1>
        <p className="kp-plain">Each machine keeps its own Keep, on that machine. Turning it on gives {machineName} a Keep of its own, and its sessions the keep tools.</p>
        <div className="kp-form-row kp-off-acts">
          <button
            className="btn sm primary"
            disabled={turning}
            onClick={() => {
              setTurning(true);
              void keepApi
                .setSettings({ on: true })
                .then(setState)
                .catch((err: Error) => toast({ text: err.message, kind: "error" }))
                .finally(() => setTurning(false));
            }}
          >
            Turn Keep on for {machineName}
          </button>
          <button className="btn sm ghost" onClick={onSettings}>
            Settings › Keep
          </button>
        </div>
      </div>
    );
  const { shelves } = state;
  if (!shelves.length)
    return (
      <div className="kp">
        <p className="kp-plain">
          No shelves are turned on here.{" "}
          <button className="linkish" onClick={onSettings}>
            Choose them in Settings
          </button>
        </p>
      </div>
    );
  const shown = shelves.includes(pick) ? pick : shelves[0]!;
  const choose = (s: string) => {
    setPick(s);
    try {
      localStorage.setItem(SHELF_KEY, s);
    } catch {
      /* remembered for this visit only */
    }
  };
  return (
    <>
      {shelves.length > 1 && (
        <div className="kp kp-shelves-wrap">
          <div className="kp-shelves" role="tablist" aria-label="Keep's shelves">
            {shelves.map((s) => (
              <button key={s} role="tab" aria-selected={shown === s} onClick={() => choose(s)}>
                {SHELF_NAMES[s] ?? s}
              </button>
            ))}
          </div>
        </div>
      )}
      {shown === "shelf" ? <KeepShelf socket={socket} /> : shown === "stickers" ? <KeepStickers socket={socket} /> : <Ledger socket={socket} onSettings={onSettings} />}
    </>
  );
}
