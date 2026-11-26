import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, ExternalLink, RotateCcw, TriangleAlert } from "lucide-react";
import { shortPath, type ToolItem } from "../transcript";
import { workbenchApi, type FileChange } from "../workbenchApi";
import { DiffView } from "./DiffView";
import { PatchRows, firstChangedLine, patchRows } from "./PatchView";

// The Diff tab: each file the session changed, as one diff from before the session to
// the file on disk now, with real line numbers. Revert puts a file back; Open in editor
// opens it on this computer at the first change.

interface Props {
  sessionId: string;
  cwd: string | null;
  /** The session's edit calls, for files whose earlier version Claude Code didn't keep. */
  edits: ToolItem[];
  /** Changes whenever the session edits something or a turn ends, to refresh. */
  refreshKey: string;
  onNotice: (text: string) => void;
}

export function ChangesPanel({ sessionId, cwd, edits, refreshKey, onNotice }: Props) {
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    // A beat after an edit lands, so the file on disk has caught up.
    const timer = setTimeout(() => {
      workbenchApi
        .changes(sessionId)
        .then((r) => !cancelled && (setFiles(r.files), setError("")))
        .catch((err) => !cancelled && setError(err.message));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sessionId, refreshKey, tick]);

  const toolsById = useMemo(() => new Map(edits.map((e) => [e.id, e])), [edits]);

  if (error && !files) return <p className="panel-empty">Couldn't read the changes: {error}</p>;
  if (!files) return edits.length ? <p className="panel-empty">Reading the changes…</p> : <p className="panel-empty">No file changes in this session yet.</p>;
  if (!files.length) return <p className="panel-empty">No file changes in this session yet.</p>;

  let added = 0;
  let removed = 0;
  const shown = files.map((f) => {
    const d = f.known && f.current !== null ? patchRows(f.original ?? "", f.current) : f.known && f.current === null ? patchRows(f.original ?? "", "") : null;
    if (d) {
      added += d.added;
      removed += d.removed;
    }
    return { f, d };
  });

  return (
    <div className="changes">
      <div className="changes-sum">
        {files.length} {files.length === 1 ? "file" : "files"} · <span className="add-n">+{added}</span> <span className="del-n">−{removed}</span>
      </div>
      {shown.map(({ f, d }) => (
        <FileBlock
          key={f.path}
          sessionId={sessionId}
          file={f}
          name={shortPath(f.path, cwd)}
          diff={d}
          tools={f.toolIds.map((id) => toolsById.get(id)).filter((t): t is ToolItem => Boolean(t))}
          onChanged={reload}
          onNotice={onNotice}
        />
      ))}
    </div>
  );
}

function FileBlock({
  sessionId,
  file,
  name,
  diff,
  tools,
  onChanged,
  onNotice,
}: {
  sessionId: string;
  file: FileChange;
  name: string;
  diff: ReturnType<typeof patchRows> | null;
  tools: ToolItem[];
  onChanged: () => void;
  onNotice: (text: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [confirm, setConfirm] = useState<null | "ask" | "drifted">(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const deleted = file.current === null;
  const created = file.known && file.original === null;
  const noChange = diff !== null && diff.rows.length === 0;

  const openAt = (line?: number) => {
    setError("");
    workbenchApi.open(sessionId, file.path, line).catch((err) => setError(err.message));
  };
  const revert = async (force: boolean) => {
    setBusy(true);
    setError("");
    try {
      await workbenchApi.revert(sessionId, file.path, force);
      setConfirm(null);
      onNotice(`Reverted ${name}. Claude doesn't know yet, so mention it in your next message if it matters.`);
      onChanged();
    } catch (err) {
      const body = (err as { body?: { drifted?: boolean } }).body;
      if (body?.drifted) setConfirm("drifted");
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="cf">
      <div className="cf-head">
        <button className="cf-toggle" aria-expanded={open} onClick={() => setOpen(!open)} title={file.path}>
          <ChevronRight className="chev" size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="cf-path">{name}</span>
          {created && <span className="cf-tag">new</span>}
          {deleted && <span className="cf-tag">deleted</span>}
        </button>
        {diff && (
          <span className="cf-stat">
            <span className="add-n">+{diff.added}</span> <span className="del-n">−{diff.removed}</span>
          </span>
        )}
      </div>
      {open && (
        <>
          {file.drifted && (
            <p className="wb-note warn">
              <TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true" />
              Changed since Claude's last edit, so this diff includes those changes too.
            </p>
          )}
          {diff ? (
            noChange ? (
              <p className="wb-note">Back to how it was before the session.</p>
            ) : (
              <PatchRows rows={diff.rows} onLine={deleted ? undefined : openAt} label={`Changes to ${name}`} />
            )
          ) : (
            <>
              <p className="wb-note">{file.reason ?? "Showing each change on its own."}</p>
              {tools.map((t) => (
                <DiffView key={t.id} name={t.name} input={t.input} maxLines={2000} />
              ))}
            </>
          )}
          {confirm ? (
            <div className="cf-confirm" role="group" aria-label="Confirm revert">
              <span>
                {confirm === "drifted"
                  ? `${name} changed after Claude's last edit. Reverting puts it back as it was before the session and drops those changes too.`
                  : created
                    ? `Delete ${name}? The session created it.`
                    : `Put ${name} back as it was before this session?`}
              </span>
              <span className="acts">
                <button className="btn xs" onClick={() => setConfirm(null)} disabled={busy}>
                  Cancel
                </button>
                <button className="btn xs danger" onClick={() => revert(confirm === "drifted")} disabled={busy}>
                  {created ? "Delete file" : "Revert file"}
                </button>
              </span>
            </div>
          ) : (
            <div className="cf-foot">
              <button
                className="btn xs"
                onClick={() => setConfirm("ask")}
                disabled={!file.known || noChange}
                title={!file.known ? file.reason : noChange ? "Nothing to revert" : undefined}
              >
                <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />
                Revert file
              </button>
              <button className="btn xs" onClick={() => openAt(diff && !deleted ? firstChangedLine(diff.rows) : undefined)} disabled={deleted}>
                <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
                Open in editor
              </button>
            </div>
          )}
          {error && <p className="wb-note error">{error}</p>}
        </>
      )}
    </section>
  );
}
