import { useEffect, useMemo, useState } from "react";
import { Check, Clock, CloudOff, LoaderCircle, Mic, Paperclip, RotateCw } from "lucide-react";
import { removeOutgoing, retryOutgoing, useOutgoing, type Outgoing as Item } from "../outbox";
import type { Attachment } from "../api";
import { copyTime } from "../copies";
import { clockOf, VOICE_BARS } from "../voice";
import { useAgentName } from "../agent";
import { useUploaded } from "../upload";
import { AttachedPictures } from "./SentFile";
import { gifsIn, SentGifs } from "./Gif";
import "../sent-files.css";
import "../voice.css";
import "../outbox.css";

// Messages on their way (outbox.ts), under the conversation until their machine has them: then
// the conversation shows them as usual. A quick send never shows here; one that waits says so.
// A voice message always shows, straight away: it's heard on the machine before it goes in (that
// can take a while), and a message that vanished meanwhile would read as lost. So do pictures:
// they can take a while to go up a slow connection, and say how much has gone.

/** A message younger than this, on a working connection, is just going: nothing to say yet. */
const QUIET_MS = 1200;

const voiceOf = (x: Item) => x.msg.attachments?.find((a) => a.voice);
const hasPictures = (x: Item) => Boolean(x.msg.attachments?.some((a) => a.kind === "image"));

export function Outgoing({ machine, sessionId, connected, onEdit }: { machine: string; sessionId: string; connected: boolean; onEdit: (text: string, files?: Attachment[]) => void }) {
  const items = useOutgoing(machine, sessionId);
  const [, tick] = useState(0);
  const young = items.filter((x) => x.state !== "failed" && connected && !voiceOf(x) && !hasPictures(x) && Date.now() - x.at < QUIET_MS);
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

function OutgoingMessage({ item, connected, onEdit }: { item: Item; connected: boolean; onEdit: (text: string, files?: Attachment[]) => void }) {
  const agent = useAgentName();
  const failed = item.state === "failed";
  const voice = voiceOf(item);
  const files = item.msg.attachments ?? [];
  const pictures = files.filter((a) => a.kind === "image").length;
  const sent = useUploaded(item.cid, item.state === "sending" && connected);
  // Edit takes it out of the outbox and puts it back in the box: words and files, a voice message as one.
  const edit = () => {
    removeOutgoing(item.cid);
    onEdit(item.msg.text, files.length ? files : undefined);
  };
  return (
    <div className={`u-msg outgoing ${failed ? "is-failed" : ""} ${voice ? "has-voice" : ""}`}>
      <OutgoingFiles files={files} />
      {voice && <VoiceOnItsWay voice={voice} peaks={item.peaks} still={failed || (!connected && item.state === "waiting")} />}
      {item.msg.text && <div className="u-bub">{item.msg.text}</div>}
      <p className="out-state" role="status">
        {failed ? (
          <>
            <span>Not sent{item.error ? `: ${item.error}` : "."}</span>
            <button type="button" className="out-act" onClick={() => retryOutgoing(item.cid)}>
              <RotateCw size={12} strokeWidth={1.75} aria-hidden="true" />
              Try again
            </button>
            <button type="button" className="out-act" onClick={edit}>
              Edit
            </button>
          </>
        ) : !connected ? (
          <>
            <Clock size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>Waiting on this device. It sends when Resonant is back.</span>
            {/* Once it went out, Resonant may have it already: only the same message may go again. */}
            {!item.tried && (
              <button type="button" className="out-act" onClick={edit}>
                Edit
              </button>
            )}
          </>
        ) : item.state === "hearing" ? (
          <>
            <Check size={12} strokeWidth={2} aria-hidden="true" />
            <span title={`Resonant writes down the words before ${agent} gets it.`}>{voice ? "Received. Processing voice…" : "Received. Listening to the audio…"}</span>
          </>
        ) : (
          <>
            <LoaderCircle size={12} strokeWidth={1.75} aria-hidden="true" className="spin" />
            <span>{voice ? "Sending voice message…" : pictures ? picturesGoing(pictures, sent) : "Sending…"}</span>
          </>
        )}
      </p>
    </div>
  );
}

/**
 * "Sending the picture… 40%" while this device still holds some of it. Once it has all left
 * here it may still be on its way (the connection keeps some), so no number then, just sending.
 */
function picturesGoing(n: number, sent: number | null): string {
  const going = n === 1 ? "Sending the picture" : `Sending ${n} pictures`;
  return sent !== null && sent < 1 ? `${going}… ${Math.floor(sent * 100)}%` : `${going}…`;
}

/**
 * The files going with a message, other than a voice message (drawn on its own below).
 * Pictures show as the conversation will show them, so nothing jumps when they land.
 */
export function OutgoingFiles({ files }: { files: Attachment[] }) {
  const pictures = useMemo(() => files.filter((a) => a.kind === "image").map((a) => `data:${a.mediaType};base64,${a.data}`), [files]);
  const others = files.filter((a) => !a.voice && a.kind !== "image" && a.kind !== "gif");
  const gifs = useMemo(() => gifsIn(files), [files]);
  if (!others.length && !pictures.length && !gifs.length) return null;
  return (
    <>
      {pictures.length > 0 && <AttachedPictures images={pictures} />}
      {gifs.length > 0 && <SentGifs gifs={gifs} />}
      {others.length > 0 && (
        <div className="msg-files">
          <span className="msg-file">
            <Paperclip size={13} strokeWidth={1.75} aria-hidden="true" />
            {others.length === 1 ? others[0]!.name : `${others.length} files`}
          </span>
        </div>
      )}
    </>
  );
}

/**
 * A voice message on its way: the chat's own voice row, with the recording's waveform and a slow
 * light running along it while it's sent and heard. `still` when it isn't moving (waiting
 * offline, or not sent).
 */
function VoiceOnItsWay({ voice, peaks, still }: { voice: Attachment; peaks?: number[]; still: boolean }) {
  // Without a meter (no Web Audio), a quiet even shape: it still reads as sound.
  const bars = useMemo(() => (peaks?.length ? peaks : Array.from({ length: VOICE_BARS }, (_, i) => 0.35 + 0.25 * Math.sin(i * 0.9) ** 2)), [peaks]);
  return (
    <div className="msg-heard">
      <div className={`sent-audio mine voice-out ${still ? "still" : ""}`} aria-label={`Voice message${voice.seconds ? `, ${clockOf(voice.seconds)}` : ""}`}>
        <span className="play" aria-hidden="true">
          <Mic size={15} strokeWidth={2} />
        </span>
        <span className="mid">
          <span className="top">
            <b>Voice message</b>
            <span className="d">{voice.seconds ? clockOf(voice.seconds) : ""}</span>
          </span>
          <span className="wave" aria-hidden="true">
            {bars.map((h, i) => (
              <i key={i} style={{ height: `${Math.round(18 + Math.min(1, h) * 82)}%`, animationDelay: `${((i / bars.length) * 2.4).toFixed(2)}s` }} />
            ))}
          </span>
        </span>
      </div>
    </div>
  );
}

/** The conversation (or Keep) shown is this device's copy: say from when, and that Resonant is coming back. */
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

/** The machine this session runs on isn't answering: most often it's restarting, and Resonant keeps trying. */
export function AwayLine({ who }: { who: string }) {
  return (
    <p className="copy-line" role="status">
      <CloudOff size={13} strokeWidth={1.75} aria-hidden="true" />
      <span>{who} isn't answering right now. It may be restarting. Reconnecting…</span>
    </p>
  );
}
