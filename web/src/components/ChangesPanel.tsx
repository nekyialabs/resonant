import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, ExternalLink, Folder, ListTree, MessageSquare, RotateCcw, Send, Trash2, TriangleAlert, FileDiff } from "lucide-react";
import { shortPath, type ToolItem } from "../transcript";
import { workbenchApi, type FileChange } from "../workbenchApi";
import { useWorkbench } from "../workbench";
import { DiffView } from "./DiffView";
import { PatchRows, firstChangedLine, patchRows, type Row } from "./PatchView";
import { ListSkeleton } from "./ui/Skeleton";
import { Empty } from "./ui/Empty";
import { useAgentName } from "../agent";

// The Diff tab: a tree of the files the session changed, then each file as one diff from
// before the session to the file on disk now, with real line numbers. Revert puts a file
// back (and Claude is told with the next message); Open in editor opens it on this
// computer at the first change. Comments on lines collect at the bottom and go to Claude
// together as one message.

interface Props {
  sessionId: string;
  cwd: string | null;
  /** The session's edit calls, for files whose earlier version Claude Code didn't keep. */
  edits: ToolItem[];
  /** Changes whenever the session edits something or a turn ends, to refresh. */
  refreshKey: string;
  onNotice: (text: string) => void;
}

interface LineComment {
  id: number;
  path: string;
  name: string;
  side: "new" | "old";
  line: number;
  code: string;
  text: string;
}

/** Comments not sent yet, per session, so they survive switching tabs. */
const unsent = new Map<string, LineComment[]>();
let nextId = 1;
const TREE_KEY = "clod.diffTree";

const at = (c: { side: "new" | "old"; line: number }, r: Row) => (c.side === "new" ? r.kind !== "del" && r.newNo === c.line : r.kind === "del" && r.oldNo === c.line);

export function ChangesPanel({ sessionId, cwd, edits, refreshKey, onNotice }: Props) {
  const agent = useAgentName();
  const wb = useWorkbench();
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const [comments, setCommentsState] = useState<LineComment[]>(() => unsent.get(sessionId) ?? []);
  const setComments = useCallback(
    (next: LineComment[]) => {
      unsent.set(sessionId, next);
      setCommentsState(next);
    },
    [sessionId],
  );
  useEffect(() => setCommentsState(unsent.get(sessionId) ?? []), [sessionId]);
  const [writing, setWriting] = useState<{ path: string; side: "new" | "old"; line: number } | null>(null);
  const [sendNote, setSendNote] = useState("");
  const [tree, setTree] = useState(() => {
    try {
      return localStorage.getItem(TREE_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [jump, setJump] = useState<{ path: string; at: number } | null>(null);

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
  // Diffs are worked out once per version of a file, not on every render (typing a comment
  // re-renders the panel), and kept between refreshes for files that didn't change.
  const diffs = useMemo(() => {
    let added = 0;
    let removed = 0;
    const shown = (files ?? []).map((f) => {
      const d = fileDiff(f);
      if (d) {
        added += d.added;
        removed += d.removed;
      }
      return { f, d };
    });
    return { shown, added, removed };
  }, [files]);
  const treeFiles = useMemo(
    () => diffs.shown.map(({ f, d }) => ({ path: f.path, name: shortPath(f.path, cwd), d, created: f.known && f.original === null, deleted: f.current === null })),
    [diffs, cwd],
  );

  if (error && !files) return <p className="panel-empty">Couldn't read the changes: {error}</p>;
  const none = (
    <Empty compact Icon={FileDiff} title="No changes yet">
      Files {agent} edits in this session show up here, ready to review.
    </Empty>
  );
  if (!files) return edits.length ? <ListSkeleton label="Reading the changes" rows={4} /> : none;
  if (!files.length) return none;

  const { shown, added, removed } = diffs;

  const toggleTree = () => {
    setTree(!tree);
    try {
      localStorage.setItem(TREE_KEY, tree ? "0" : "1");
    } catch {
      // private window
    }
  };

  const addComment = (c: Omit<LineComment, "id">) => {
    setComments([...comments, { ...c, id: nextId++ }]);
    setWriting(null);
    setSendNote("");
  };
  const send = () => {
    if (!wb || !comments.length) return;
    if (wb.sendPrompt(commentsPrompt(comments))) {
      setComments([]);
      setSendNote("");
    } else setSendNote(wb.busy ? `${agent} is working. Send when it's done.` : "Can't send right now. Check the connection.");
  };

  return (
    <div className={`changes ${comments.length ? "with-comments" : ""}`}>
      <div className="changes-sum">
        <button className="changes-tree-toggle" aria-expanded={tree} onClick={toggleTree} title={tree ? "Hide the file tree" : "Show the file tree"}>
          <ListTree size={13} strokeWidth={1.75} aria-hidden="true" />
          {files.length} {files.length === 1 ? "file" : "files"}
        </button>
        <span>
          · <span className="add-n">+{added}</span> <span className="del-n">−{removed}</span>
        </span>
      </div>
      {tree && (
        <FileTree
          files={treeFiles}
          comments={comments}
          onPick={(path) => setJump({ path, at: Date.now() })}
        />
      )}
      {shown.map(({ f, d }) => {
        const name = shortPath(f.path, cwd);
        const mine = comments.filter((c) => c.path === f.path);
        return (
          <FileBlock
            key={f.path}
            sessionId={sessionId}
            file={f}
            name={name}
            diff={d}
            tools={f.toolIds.map((id) => toolsById.get(id)).filter((t): t is ToolItem => Boolean(t))}
            onChanged={reload}
            onNotice={onNotice}
            jump={jump?.path === f.path ? jump.at : 0}
            onComment={
              wb
                ? (r) => {
                    const side = r.kind === "del" ? "old" : "new";
                    const line = (side === "old" ? r.oldNo : r.newNo) ?? 0;
                    setWriting({ path: f.path, side, line });
                  }
                : undefined
            }
            after={(r) => (
              <>
                {mine
                  .filter((c) => at(c, r))
                  .map((c) => (
                    <div key={c.id} className="lc">
                      <MessageSquare size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span className="lc-text">{c.text}</span>
                      <button className="btn icon xs muted" aria-label="Delete comment" title="Delete comment" onClick={() => setComments(comments.filter((x) => x.id !== c.id))}>
                        <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                {writing && writing.path === f.path && at(writing, r) && (
                  <CommentBox
                    label={`${name}, ${writing.side === "old" ? "removed line" : "line"} ${writing.line}`}
                    onCancel={() => setWriting(null)}
                    onAdd={(text) => addComment({ path: f.path, name, side: writing.side, line: writing.line, code: r.text, text })}
                  />
                )}
              </>
            )}
          />
        );
      })}
      {comments.length > 0 && (
        <div className="cm-bar" role="group" aria-label={`Comments for ${agent}`}>
          <MessageSquare size={13} strokeWidth={1.75} aria-hidden="true" />
          <span className="cm-n">
            {sendNote ||
              `${comments.length} ${comments.length === 1 ? "comment" : "comments"} on ${new Set(comments.map((c) => c.path)).size === 1 ? comments[0].name : `${new Set(comments.map((c) => c.path)).size} files`}`}
          </span>
          <span className="push acts">
            <button className="btn xs" onClick={() => setComments([])}>
              Discard
            </button>
            <button className="btn xs primary" onClick={send} disabled={wb?.busy} title={wb?.busy ? `${agent} is working. Send when it's done.` : undefined}>
              <Send size={12} strokeWidth={1.75} aria-hidden="true" />
              Send to {agent}
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

type Diff = ReturnType<typeof patchRows>;
const diffCache = new Map<string, { original: string | null; current: string | null; d: Diff }>();

/** A file's diff from before the session to now, reusing the last one if neither side changed. */
function fileDiff(f: FileChange): Diff | null {
  if (!f.known) return null;
  const hit = diffCache.get(f.path);
  if (hit && hit.original === f.original && hit.current === f.current) return hit.d;
  const d = patchRows(f.original ?? "", f.current ?? "");
  diffCache.delete(f.path);
  diffCache.set(f.path, { original: f.original, current: f.current, d });
  // Keep the cache to the files of a big session or two.
  if (diffCache.size > 400) diffCache.delete(diffCache.keys().next().value!);
  return d;
}

/** Diffs longer than this start folded, so a big session's panel opens quickly. */
const FOLD_ROWS = 400;

/** The comments as one message to Claude. */
export function commentsPrompt(comments: { name: string; side: "new" | "old"; line: number; code: string; text: string }[]): string {
  const parts = comments.map((c) => {
    const code = c.code.trim().length > 160 ? c.code.trim().slice(0, 159) + "…" : c.code.trim();
    const where = `${c.name}, ${c.side === "old" ? "removed line" : "line"} ${c.line}`;
    return `${where}${code ? `: \`${code.replace(/`/g, "'")}\`` : ""}\n${c.text.trim()}`;
  });
  const intro = comments.length === 1 ? "A comment on your changes, from the diff:" : "Comments on your changes, from the diff:";
  return `${intro}\n\n${parts.join("\n\n")}`;
}

function CommentBox({ label, onCancel, onAdd }: { label: string; onCancel: () => void; onAdd: (text: string) => void }) {
  const [text, setText] = useState("");
  const add = () => text.trim() && onAdd(text);
  return (
    <div className="lc-box">
      <label>
        <span className="sr-only">Comment on {label}</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={`Comment on ${label}`}
          rows={2}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              add();
            } else if (e.key === "Escape") onCancel();
          }}
        />
      </label>
      <span className="acts">
        <button className="btn xs" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn xs primary" onClick={add} disabled={!text.trim()}>
          Add comment
        </button>
      </span>
    </div>
  );
}

interface TreeFile {
  path: string;
  name: string;
  d: ReturnType<typeof patchRows> | null;
  created: boolean;
  deleted: boolean;
}

/** The changed files grouped by folder. Click one to scroll to its diff. */
function FileTree({ files, comments, onPick }: { files: TreeFile[]; comments: LineComment[]; onPick: (path: string) => void }) {
  const groups = useMemo(() => {
    const byDir = new Map<string, TreeFile[]>();
    for (const f of files) {
      const norm = f.name.replace(/\\/g, "/");
      const cut = norm.lastIndexOf("/");
      const dir = cut < 0 ? "" : norm.slice(0, cut);
      const list = byDir.get(dir) ?? [];
      list.push(f);
      byDir.set(dir, list);
    }
    return [...byDir.entries()]
      .sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b, undefined, { numeric: true })))
      .map(([dir, list]) => ({ dir, list: list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) }));
  }, [files]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  return (
    <ul className="ft" role="tree" aria-label="Changed files">
      {groups.map(({ dir, list }) => {
        const open = !closed.has(dir);
        const rows = list.map((f) => {
          const base = f.name.replace(/\\/g, "/").split("/").pop();
          const n = comments.filter((c) => c.path === f.path).length;
          return (
            <li key={f.path} role="treeitem" className={`ft-file ${dir ? "nested" : ""}`}>
              <button onClick={() => onPick(f.path)} title={f.name}>
                <span className={`ft-dot ${f.created ? "new" : f.deleted ? "gone" : ""}`} aria-hidden="true" />
                <span className="ft-name">{base}</span>
                {f.created && <span className="sr-only"> (new)</span>}
                {f.deleted && <span className="sr-only"> (deleted)</span>}
                {n > 0 && (
                  <span className="ft-cm" title={`${n} ${n === 1 ? "comment" : "comments"}`}>
                    <MessageSquare size={10} strokeWidth={2} aria-hidden="true" />
                    {n}
                  </span>
                )}
                {f.d && (
                  <span className="ft-stat">
                    <span className="add-n">+{f.d.added}</span> <span className="del-n">−{f.d.removed}</span>
                  </span>
                )}
              </button>
            </li>
          );
        });
        if (!dir) return rows;
        return (
          <li key={`dir:${dir}`} role="treeitem" aria-expanded={open} className="ft-dir">
            <button
              onClick={() =>
                setClosed((s) => {
                  const next = new Set(s);
                  if (open) next.add(dir);
                  else next.delete(dir);
                  return next;
                })
              }
              title={dir}
            >
              <ChevronRight className="chev" size={12} strokeWidth={1.75} aria-hidden="true" />
              <Folder size={12} strokeWidth={1.75} aria-hidden="true" />
              <span className="ft-name">{`‎${dir}‎`}</span>
            </button>
            {open && <ul role="group">{rows}</ul>}
          </li>
        );
      })}
    </ul>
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
  jump,
  onComment,
  after,
}: {
  sessionId: string;
  file: FileChange;
  name: string;
  diff: ReturnType<typeof patchRows> | null;
  tools: ToolItem[];
  onChanged: () => void;
  onNotice: (text: string) => void;
  /** Changes when the file tree asks to show this file. */
  jump: number;
  onComment?: (row: Row) => void;
  after: (row: Row) => ReactNode;
}) {
  const agent = useAgentName();
  const big = (diff?.rows.length ?? 0) > FOLD_ROWS;
  const [open, setOpen] = useState(!big);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!jump) return;
    setOpen(true);
    requestAnimationFrame(() => section.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [jump]);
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
      onNotice(`Reverted ${name}. ${agent} gets told with your next message.`);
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
    <section className="cf" ref={section}>
      <div className="cf-head">
        <button className="cf-toggle" aria-expanded={open} onClick={() => setOpen(!open)} title={file.path}>
          <ChevronRight className="chev" size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="cf-path">{name}</span>
          {created && <span className="cf-tag">new</span>}
          {deleted && <span className="cf-tag">deleted</span>}
          {big && !open && <span className="cf-tag">{diff!.rows.length.toLocaleString()} lines</span>}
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
              Changed since {agent}'s last edit, so this diff includes those changes too.
            </p>
          )}
          {diff ? (
            noChange ? (
              <p className="wb-note">Back to how it was before the session.</p>
            ) : (
              <PatchRows
                rows={diff.rows}
                onLine={deleted ? undefined : openAt}
                label={`Changes to ${name}`}
                onComment={onComment ? (r) => onComment(r) : undefined}
                after={(i) => after(diff.rows[i])}
              />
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
                  ? `${name} changed after ${agent}'s last edit. Reverting puts it back as it was before the session and drops those changes too.`
                  : created
                    ? `Delete ${name}? The session created it.`
                    : `Put ${name} back as it was before this session?`}
              </span>
              <span className="acts">
                <button className="btn xs" onClick={() => setConfirm(null)} disabled={busy}>
                  Cancel
                </button>
                <button className="btn xs danger" onClick={() => revert(confirm === "drifted")} disabled={busy} data-busy={busy || undefined}>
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
