import { useEffect, useState } from "react";
import { Clock, CloudOff, LoaderCircle, Paperclip, RotateCw } from "lucide-react";
import { removeOutgoing, retryOutgoing, useOutgoing, type Outgoing as Item } from "../outbox";
import { copyTime } from "../copies";
import "../outbox.css";

// Messages on their way (outbox.ts), under the conversation until their machine has them: then
// the conversation shows them as usual. A quick send never shows here; one that waits says so.

/** A message younger than this, on a working connection, is just going: nothing to say yet. */
const QUIET_MS = 1200;

export function Outgoing({ machine, sessionId, connected, onEdit }: { machine: string; sessionId: string; connected: boolean; onEdit: (text: string) => void }) {
  const items = useOutgoing(machine, sessionId);
  const [, tick] = useState(0);
  const young = items.filter((x) => x.state !== "failed" && connected && Date.now() - x.at < QUIET_MS);
  useEffect(() => {
    if (!young.length) return;
    const t = window.setTimeout(() => tick((n) => n + 1), QUIET_MS);
    return () => window.clearTimeout(t);
  }, [young.length]);
  const shown = items.filter((x) => !young.includes(x));
  if (!shown.length) return null;
  return (
    <>
      {shown.map((x) => (
        <OutgoingMessage key={x.cid} item={x} connected={connected} onEdit={onEdit} />
      ))}
    </>
  );
}

function OutgoingMessage({ item, connected, onEdit }: { item: Item; connected: boolean; onEdit: (text: string) => void }) {
  const files = item.msg.attachments?.length ?? 0;
  const failed = item.state === "failed";
  return (
    <div className={`u-msg outgoing ${failed ? "is-failed" : ""}`}>
      {files > 0 && (
        <div className="msg-files">
          <span className="msg-file">
            <Paperclip size={13} strokeWidth={1.75} aria-hidden="true" />
            {files === 1 ? (item.msg.attachments![0]!.voice ? "Voice message" : item.msg.attachments![0]!.name) : `${files} files`}
          </span>
        </div>
      )}
      {item.msg.text && <div className="u-bub">{item.msg.text}</div>}
      <p className="out-state" role="status">
        {failed ? (
          <>
            <span>Not sent{item.error ? `: ${item.error}` : "."}</span>
            <button type="button" className="out-act" onClick={() => retryOutgoing(item.cid)}>
              <RotateCw size={12} strokeWidth={1.75} aria-hidden="true" />
              Try again
            </button>
            <button
              type="button"
              className="out-act"
              onClick={() => {
                removeOutgoing(item.cid);
                onEdit(item.msg.text);
              }}
            >
              Edit
            </button>
          </>
        ) : !connected ? (
          <>
            <Clock size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>Waiting on this device. It sends when Clod is back.</span>
            {/* Once it went out, Clod may have it already: only the same message may go again. */}
            {!item.tried && (
              <button
                type="button"
                className="out-act"
                onClick={() => {
                  removeOutgoing(item.cid);
                  onEdit(item.msg.text);
                }}
              >
                Edit
              </button>
            )}
          </>
        ) : (
          <>
            <LoaderCircle size={12} strokeWidth={1.75} aria-hidden="true" className="spin" />
            <span>Sending…</span>
          </>
        )}
      </p>
    </div>
  );
}

/** The conversation (or Keep) shown is this device's copy: say from when, and that Clod is coming back. */
export function CopyLine({ at, connected }: { at: number; connected: boolean }) {
  return (
    <p className="copy-line" role="status">
      <CloudOff size={13} strokeWidth={1.75} aria-hidden="true" />
      <span>
        From {copyTime(at)}, {connected ? "loading the latest…" : "reconnecting…"}
      </span>
    </p>
  );
}
