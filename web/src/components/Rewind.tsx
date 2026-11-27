import { useCallback, useEffect, useRef, useState } from "react";
import { FileClock, GitBranch, History, Loader2, Pencil, Undo2 } from "lucide-react";
import type { Attachment, ServerMessage, Socket } from "../api";
import type { RewindPreview, RewindState } from "../../../server/protocol";
import type { Transcript } from "../transcript";
import { useChatActions } from "./MessageActions";
import "../rewind.css";
import { useAgentName } from "../agent";

// "Edit from here" (T3 Code's name for it, and its two choices): go back to before one of
// your messages, with the files or without, and the message returns to the box to change
// and send again. Claude Code's file checkpoints put the files back (server/rewind.ts). Until
// the next message goes, a band above the box says what happened and offers Undo.
// "Keep this conversation as its own session" and the band are Clod's own ideas.

export interface RewindAsk {
  uuid: string;
  text: string;
}

/** Text and files to put back in the box. */
export interface Restore {
  text: string;
  at: number;
  files?: Attachment[];
}

/** The rewind state of one session, from the server, and what the page does with it. */
export function useRewind({
  socket,
  sessionId,
  transcript,
  rerender,
  reload,
  afterTurn,
  onRestore,
}: {
  socket: Socket;
  sessionId: string;
  transcript: { current: Transcript };
  rerender: () => void;
  /** Read the history again now. */
  reload: () => void;
  /** Read the history again when this turn ends. */
  afterTurn: () => void;
  onRestore: (r: Restore) => void;
}) {
  const [rewind, setRewind] = useState<RewindState | null>(null);
  const [ask, setAsk] = useState<RewindAsk | null>(null);
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [going, setGoing] = useState(false);
  /** The message this page asked to go back to: its words go back in this page's box. */
  const asked = useRef<string | null>(null);
  const shown = useRef<RewindState | null>(null);
  const live = useRef({ rerender, reload, afterTurn, onRestore });
  live.current = { rerender, reload, afterTurn, onRestore };

  useEffect(() => {
    setRewind(null);
    setAsk(null);
    shown.current = null;
  }, [sessionId]);

  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
        if (msg.type === "rewind_preview") {
          setPreview((p) => (asked.current === null ? msg.preview : p));
          return;
        }
        if (msg.type === "error") setGoing(false);
        if (msg.type !== "rewind_state") return;
        const r = msg.rewind;
        if (r) {
          if (transcript.current.cutFrom(r.uuid)) live.current.rerender();
          if (asked.current === r.uuid) {
            asked.current = null;
            setGoing(false);
            setAsk(null);
            live.current.onRestore({ text: r.text, at: Date.now(), files: msg.attachments });
          }
        } else if (shown.current) {
          // The next message went: the new turn shows as it comes, and the history is read
          // again once it ends. Undo: read it again now, with everything back.
          if (msg.carriedOn) live.current.afterTurn();
          else live.current.reload();
        }
        shown.current = r;
        setRewind(r);
      }),
    [socket, sessionId, transcript],
  );

  const open = useCallback(
    (uuid: string, text: string) => {
      asked.current = null;
      setPreview(null);
      setGoing(false);
      setAsk({ uuid, text });
      socket.send({ type: "rewind_preview", sessionId, uuid });
    },
    [socket, sessionId],
  );
  const go = (files: boolean, keep: boolean) => {
    if (!ask) return;
    asked.current = ask.uuid;
    setGoing(true);
    socket.send({ type: "rewind", sessionId, uuid: ask.uuid, files, keep });
  };
  const undo = () => socket.send({ type: "rewind_undo", sessionId });
  const forkAt = (uuid: string) => socket.send({ type: "fork_at", sessionId, uuid });
  const cancel = () => {
    asked.current = null;
    setAsk(null);
  };
  return { rewind, ask, preview, going, open, go, undo, forkAt, cancel };
}

/** The pencil on your own messages. */
export function EditFromHereButton({ uuid, text }: { uuid?: string; text: string }) {
  const chat = useChatActions();
  if (!chat?.editFrom || !uuid) return null;
  const run = chat.editFrom;
  return (
    <button
      type="button"
      className="btn icon xs muted"
      aria-label="Edit from here"
      data-tip="Edit from here: go back to before this message"
      onClick={() => run(uuid, text)}
    >
      <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/** On a reply: carry on from here in a copy of the conversation. */
export function ForkHereButton({ uuid }: { uuid?: string }) {
  const chat = useChatActions();
  if (!chat?.forkAt || !uuid) return null;
  const run = chat.forkAt;
  return (
    <button
      type="button"
      className="btn icon xs muted desk-only"
      aria-label="Fork from here"
      data-tip="Fork from here: a new session with the conversation up to this reply"
      onClick={() => run(uuid)}
    >
      <GitBranch size={14} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/** Ask before going back: what goes, which files, and the two ways (T3 Code's layout). */
export function RewindDialog({
  ask,
  preview,
  going,
  onCancel,
  onGo,
}: {
  ask: RewindAsk;
  preview: RewindPreview | null;
  going: boolean;
  onCancel: () => void;
  onGo: (files: boolean, keep: boolean) => void;
}) {
  const agent = useAgentName();
  const [keep, setKeep] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current;
    el?.querySelector<HTMLElement>(".rw-go")?.focus({ preventScroll: true });
    // Tab stays inside (ui/focusTrap.ts does that for every modal dialog).
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [onCancel]);
  const blocked = preview && preview.conversation !== true ? preview.conversation : null;
  const files = preview?.files ?? [];
  const canFiles = Boolean(preview && !blocked && files.length > 0);
  return (
    <div className="rw-backdrop" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div ref={box} className="rw-dialog" role="dialog" aria-modal="true" aria-labelledby="rw-title" aria-describedby="rw-what">
        <h2 id="rw-title" className="rw-title">
          <History size={17} strokeWidth={1.75} aria-hidden="true" />
          Edit from here?
        </h2>
        <blockquote className="rw-quote">{ask.text || "Your message"}</blockquote>
        <p id="rw-what" className="rw-what">
          The conversation goes back to before this message, and {agent} forgets what came after it. Your message returns to the box, to change and send again.
        </p>

        <div className="rw-files" aria-live="polite">
          {!preview ? (
            <p className="rw-checking">
              <Loader2 size={14} strokeWidth={1.75} className="spin" aria-hidden="true" />
              Checking which files {agent} changed since…
            </p>
          ) : blocked ? (
            <p className="rw-note warn">{blocked}</p>
          ) : files.length ? (
            <>
              <p className="rw-files-head">
                <FileClock size={14} strokeWidth={1.75} aria-hidden="true" />
                {files.length === 1 ? "1 file" : `${files.length} files`} {agent} changed since
                {(preview.insertions > 0 || preview.deletions > 0) && (
                  <span className="rw-counts">
                    <span className="add-n">+{preview.insertions}</span>
                    <span className="del-n">−{preview.deletions}</span>
                  </span>
                )}
              </p>
              <ul className="rw-list">
                {files.slice(0, 8).map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
                {files.length > 8 && <li className="rw-more">and {files.length - 8} more</li>}
              </ul>
              <p className="rw-note">
                Only changes made with {agent}'s edit tools go back. Commands it ran, like sed or git, and your own edits stay as they are.
              </p>
            </>
          ) : (
            <p className="rw-note">{preview.filesNote ?? `${agent} hasn't changed any files since this message.`}</p>
          )}
        </div>

        {!blocked && (
          <label className="rw-keep">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            <span>Keep this conversation as it is now, as its own session</span>
          </label>
        )}

        <div className="rw-acts">
          <button type="button" className="btn sm rw-cancel" onClick={onCancel}>
            Cancel
          </button>
          {canFiles && (
            <button type="button" className="btn sm danger" disabled={going} onClick={() => onGo(true, keep)}>
              Put files back too
            </button>
          )}
          <button type="button" className="btn sm primary rw-go" disabled={going || !preview || Boolean(blocked)} onClick={() => onGo(false, keep)}>
            {going && <Loader2 size={14} strokeWidth={1.75} className="spin" aria-hidden="true" />}
            {canFiles ? "Go back, keep files" : "Go back"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Above the box while a rewind waits for the next message. */
export function RewindBand({ rewind, onUndo, onOpen }: { rewind: RewindState; onUndo: () => void; onOpen: (sessionId: string) => void }) {
  const n = rewind.files.length;
  const kept = rewind.keptAs && rewind.keptAs.id !== rewind.sessionId ? rewind.keptAs : null;
  return (
    <div className="banner rewind-band" role="status">
      <span className="rw-band-what">
        <History size={15} strokeWidth={1.75} aria-hidden="true" />
        <span>
          Went back to before <q>{short(rewind.text)}</q>
          {n > 0 && `, and put ${n === 1 ? "1 file" : `${n} files`} back`}. Send to carry on from here.
        </span>
      </span>
      <span className="acts">
        {kept && (
          <button type="button" className="btn sm" onClick={() => onOpen(kept.id)} data-tip={kept.title}>
            <GitBranch size={14} strokeWidth={1.75} aria-hidden="true" />
            Open the old one
          </button>
        )}
        <button
          type="button"
          className="btn sm"
          onClick={onUndo}
          data-tip={n && !rewind.undoFiles ? "The conversation comes back; the files were too big to copy, so they stay" : undefined}
        >
          <Undo2 size={14} strokeWidth={1.75} aria-hidden="true" />
          Undo
        </button>
      </span>
    </div>
  );
}

function short(text: string): string {
  const one = text.replace(/\s+/g, " ").trim() || "your message";
  return one.length > 60 ? one.slice(0, 59) + "…" : one;
}
