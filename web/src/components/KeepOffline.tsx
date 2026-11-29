import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { useKeepCopyAt } from "../keep-api";
import { useKeepWaiting } from "../outbox";
import { CopyLine } from "./Outgoing";

// Above Keep while its machine can't be reached: the page is this device's copy from then, and
// the taps made since wait here (outbox.ts) and go once the machine is back.

/** The machine's socket, where the page has one (a test may pass a stand-in without these). */
type Live = { connected?: boolean; onState?: (fn: (connected: boolean) => void) => () => void };

export function KeepOfflineLines({ machine, socket: given }: { machine: string; socket: object }) {
  const socket = given as Live;
  const copyAt = useKeepCopyAt(machine);
  const waiting = useKeepWaiting(machine);
  const [connected, setConnected] = useState(Boolean(socket.connected));
  useEffect(() => {
    setConnected(Boolean(socket.connected));
    return socket.onState?.(setConnected);
  }, [socket]);
  if (copyAt === null && !waiting) return null;
  return (
    <div className="kp kp-offline">
      {copyAt !== null && <CopyLine at={copyAt} connected={connected} />}
      {waiting > 0 && (
        <p className="copy-line">
          <Clock size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {waiting === 1 ? "1 tap is" : `${waiting} taps are`} saved on this device, and go{waiting === 1 ? "es" : ""} to Keep when Resonant is back.
          </span>
        </p>
      )}
    </div>
  );
}
