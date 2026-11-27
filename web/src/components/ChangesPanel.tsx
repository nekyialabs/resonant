import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, ExternalLink, Folder, GitCommitHorizontal, ListTree, MessageSquare, RotateCcw, Send, Trash2, TriangleAlert, FileDiff } from "lucide-react";
import { shortPath, type ToolItem } from "../transcript";
import { workbenchApi, type FileChange } from "../workbenchApi";
import { useWorkbench } from "../workbench";
import { DiffView } from "./DiffView";
import { PatchRows, firstChangedLine, patchRows, revertHunk, type Row } from "./PatchView";
import { gitApi } from "../gitApi";
import { openGit, refreshGit, useGitStatus } from "../gitStore";
import { useThumb } from "./ui/thumb";
import { toast } from "./ui/toast";
import { ListSkeleton } from "./ui/Skeleton";
import { Empty } from "./ui/Empty";
import { useAgentName } from "../agent";

// The Diff tab: a tree of the files the session changed, then each file as one diff from
// before the session to the file on disk now, with real line numbers. Revert puts a file
// back (and Claude is told with the next message); Open in editor opens it on this
// computer at the first change. Comments on lines collect at the bottom and go to Claude
// together as one message.
//
// What it compares (git from the page): what Claude changed this session (the default) or since
// your last message, or, in a git repository, everything not committed yet or the whole branch
// against the branch it started from. Each part (hunk) of a diff can be reverted on its own.

export type DiffSource = "session" | "turn" | "uncommitted" | "branch";
const chosenSource = new Map<string, DiffSource>();

/** Show this source next time the Diff tab shows this session (the Git card's Review). */
export function setDiffSource(sessionId: string, source: DiffSource) {
  chosenSource.set(sessionId, source);
  window.dispatchEvent(new CustomEvent("clod:diff-source", { detail: { sessionId, source } }));
}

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
  const [source, setSourceState] = useState<DiffSource>(() => chosenSource.get(sessionId) ?? "session");
  const setSource = useCallback(
    (next: DiffSource) => {
      chosenSource.set(sessionId, next);
      setSourceState(next);
      setFiles(null);
    },
    [sessionId],
  );
  useEffect(() => {
    setSourceState(chosenSource.get(sessionId) ?? "session");
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; source: DiffSource }>).detail;
      if (d?.sessionId === sessionId) (setSourceState(d.source), setFiles(null));
    };
    window.addEventListener("clod:diff-source", on);
    return () => window.removeEventListener("clod:diff-source", on);
  }, [sessionId]);
  const git = useGitStatus(sessionId, refreshKey).status;
  const repo = Boolean(git?.repo);
  const thumb = useThumb<HTMLDivElement>();
  const [base, setBase] = useState<string | null>(null);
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
      const ask: Promise<{ files: FileChange[]; base?: string | null }> =
        source === "turn" ? gitApi.turnChanges(sessionId) : source === "uncommitted" || source === "branch" ? gitApi.changes(sessionId, source) : workbenchApi.changes(sessionId);
      ask
        .then((r) => !cancelled && (setFiles(r.files), setBase(r.base ?? null), setError("")))
        .catch((err) => !cancelled && (setError(err.message), setFiles([])));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sessionId, refreshKey, tick, source]);
  // A git source on a folder that isn't a repository falls back to the session's changes.
  useEffect(() => {
    if (git && !git.repo && (source === "uncommitted" || source === "branch")) setSource("session");
  }, [git, source, setSource]);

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

  const sources = (
    <div className="changes-src">
      <div className="seg" role="radiogroup" aria-label="Compare" ref={thumb}>
        {(
          [
            ["turn", "Last turn", `What ${agent} changed since your last message`],
            ["session", "Session", `Everything ${agent} changed in this session`],
            ...(repo
              ? [
                  ["uncommitted", "Uncommitted", "Every change in the folder since the last commit, by anyone"],
                  ["branch", "Branch", git?.defaultBranch ? `Everything this branch changes against ${git.defaultBranch}, committed or not` : "Everything this branch changes"],
                ]
              : []),
          ] as [DiffSource, string, string][]
        ).map(([key, label, tip]) => (
          <button key={key} role="radio" aria-checked={source === key} onClick={() => source !== key && setSource(key)} data-tip={tip}>
            {label}
          </button>
        ))}
      </div>
      {repo && git!.files.length > 0 && (
        <button className="btn xs changes-commit" onClick={() => openGit(sessionId, "commit")} data-tip={`Commit the ${git!.files.length} uncommitted ${git!.files.length === 1 ? "file" : "files"}`}>
          <GitCommitHorizontal size={13} strokeWidth={1.75} aria-hidden="true" />
          Commit…
        </button>
      )}
    </div>
  );
  const emptyText: Record<DiffSource, [string, string]> = {
    session: ["No changes yet", `Files ${agent} edits in this session show up here, ready to review.`],
    turn: ["Nothing changed this turn", `${agent} hasn't edited any files since your last message.`],
    uncommitted: ["Nothing uncommitted", "The folder matches the last commit."],
    branch: ["No changes on this branch", git?.defaultBranch ? `This branch matches ${git.defaultBranch}.` : "This branch matches the one it started from."],
  };
  // Every state keeps the same outer element, so the source switch stays the same element too.
  const none = (
    <div className="changes">
      {sources}
      <Empty compact Icon={FileDiff} title={emptyText[source][0]}>
        {error ? `Couldn't read the changes: ${error}` : emptyText[source][1]}
      </Empty>
    </div>
  );
  if (!files)
    return source !== "session" || edits.length ? (
      <div className="changes">
        {sources}
        <ListSkeleton label="Reading the changes" rows={4} />
      </div>
    ) : (
      none
    );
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
      {sources}
      <div className="changes-sum">
        <button className="changes-tree-toggle" aria-expanded={tree} onClick={toggleTree} title={tree ? "Hide the file tree" : "Show the file tree"}>
          <ListTree size={13} strokeWidth={1.75} aria-hidden="true" />
          {files.length} {files.length === 1 ? "file" : "files"}
        </button>
        <span>
          · <span className="add-n">+{added}</span> <span className="del-n">−{removed}</span>
        </span>
        {source === "branch" && base && <span className="changes-base">against {base}</span>}
        {source === "uncommitted" && <span className="changes-base">since the last commit</span>}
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
            key={`${source}:${f.path}`}
            sessionId={sessionId}
            source={source}
            base={base}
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
  source,
  base,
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
  source: DiffSource;
  /** What a git source compares against, such as main. */
  base: string | null;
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

  // One part put back as it was; Undo writes the file as it was a moment ago.
  const revertPart = async (hunk: number) => {
    if (file.original === null || file.current === null) return;
    const r = revertHunk(file.original, file.current, hunk);
    if (!r) {
      setError("That part no longer matches the file. Look again.");
      onChanged();
      return;
    }
    setError("");
    try {
      const done = await gitApi.revertPart(sessionId, file.path, file.stamp, r.text, r.lines);
      const was = file.current;
      onChanged();
      void refreshGit(sessionId);
      toast({
        text: `Reverted ${r.lines} of ${name}. ${agent} gets told with your next message.`,
        action: {
          label: "Undo",
          run: () =>
            void gitApi
              .revertPart(sessionId, file.path, done.stamp, was, r.lines, true)
              .then(() => (onChanged(), void refreshGit(sessionId)))
              .catch((err) => toast({ kind: "error", text: (err as Error).message })),
        },
      });
    } catch (err) {
      setError((err as Error).message);
      onChanged();
    }
  };
  const openAt = (line?: number) => {
    setError("");
    workbenchApi.open(sessionId, file.path, line).catch((err) => setError(err.message));
  };
  // The session's own Revert puts a file back as it was before the session; the other sources
  // write back their own "before" (as at your last message, the last commit, or the base).
  const ownRevert = source === "session" || (source === "turn" && created);
  const canRevert = file.known && !noChange && (ownRevert || file.original !== null);
  const before =
    source === "session" ? "before this session" : source === "turn" ? "before your last message" : source === "uncommitted" ? "as at the last commit" : `as it is on ${base ?? "the base branch"}`;
  const revert = async (force: boolean) => {
    setBusy(true);
    setError("");
    try {
      if (ownRevert) await workbenchApi.revert(sessionId, file.path, force);
      else await gitApi.revertPart(sessionId, file.path, file.stamp, file.original ?? "", "the whole file");
      setConfirm(null);
      onNotice(`Reverted ${name}. ${agent} gets told with your next message.`);
      onChanged();
      if (source !== "session") void refreshGit(sessionId);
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
          {file.drifted && source === "session" && (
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
                onRevertHunk={file.known && file.original !== null && file.current !== null ? (h) => void revertPart(h) : undefined}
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
                  : created && ownRevert
                    ? `Delete ${name}? ${source === "turn" ? "It was made after your last message." : "The session created it."}`
                    : `Put ${name} back ${before}?`}
              </span>
              <span className="acts">
                <button className="btn xs" onClick={() => setConfirm(null)} disabled={busy}>
                  Cancel
                </button>
                <button className="btn xs danger" onClick={() => revert(confirm === "drifted")} disabled={busy} data-busy={busy || undefined}>
                  {created && ownRevert ? "Delete file" : "Revert file"}
                </button>
              </span>
            </div>
          ) : (
            <div className="cf-foot">
              <button
                className="btn xs"
                onClick={() => setConfirm("ask")}
                disabled={!canRevert}
                title={!file.known ? file.reason : noChange ? "Nothing to revert" : !canRevert ? "New since then: delete it yourself if you don't want it" : undefined}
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
