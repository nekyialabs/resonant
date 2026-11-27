import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "../worktrees.css";
import { Check, ExternalLink, FolderGit2, GitMerge, GitBranch, Layers, LoaderCircle, Trash2, Columns3, TriangleAlert } from "lucide-react";
import type { SessionSettings, SessionSummary, WorktreeTag } from "../../../server/protocol";
import { finished, openTries, worktreeApi, worktreeNote, type Tries, type Try, type WorktreeSession, type WorktreeState } from "../worktreeApi";
import { folderName } from "../folders";
import { ago } from "../time";
import { Modal } from "./GitControls";
import { MenuButton } from "./MenuButton";
import { Markdown } from "./Markdown";
import { stateOf, StatusLabel } from "./Status";
import { Select } from "./ui/Select";
import { toast } from "./ui/toast";
import { EFFORT_LABEL, ModelPicker, effective, shortName, useModels } from "./ModelPicker";
import { useAgentName } from "../agent";

// Parallel work in worktrees (SOTA chunk 8), the page side:
// - WorkspacePicker: New session's "This folder / New worktree / Try 2 ways / Try 3 ways";
// - WorktreeRowTag: the sidebar row's worktree (or "Try 2 of 3") in place of its branch;
// - WorktreeSection: the Git card's part about the worktree: merge back, compare the tries,
//   every worktree of the repository;
// - WorktreesDialog: every worktree of a repository, with what each holds, and Remove;
// - TriesView: the tries started from one message, side by side, with "Keep this one".

// ---- New session ----

export type WorkspaceKind = "here" | "worktree" | "tries2" | "tries3";
export interface Workspace {
  kind: WorkspaceKind;
  /** Typed by the person; empty lets Claude name it. */
  branch: string;
  tries: SessionSettings[];
}

export const HERE: Workspace = { kind: "here", branch: "", tries: [] };

const KIND_LABEL: Record<WorkspaceKind, string> = { here: "This folder", worktree: "New worktree", tries2: "Try 2 ways", tries3: "Try 3 ways" };

/** The "where" select on New session, shown once the folder turns out to be a git repository. */
export function WorkspaceSelect({ value, onChange, disabled }: { value: Workspace; onChange: (w: Workspace) => void; disabled?: boolean }) {
  return (
    <Select
      variant="bare"
      className="hero-workspace-select"
      label="Where it works"
      icon={value.kind === "here" ? <GitBranch size={12} strokeWidth={1.75} aria-hidden="true" /> : <FolderGit2 size={12} strokeWidth={1.75} aria-hidden="true" />}
      value={value.kind}
      disabled={disabled}
      onChange={(k) => onChange({ ...value, kind: k as WorkspaceKind })}
      options={[
        { value: "here", label: KIND_LABEL.here, sub: "as it is" },
        { value: "worktree", label: KIND_LABEL.worktree, sub: "its own branch" },
        { value: "tries2", label: KIND_LABEL.tries2, sub: "compare" },
        { value: "tries3", label: KIND_LABEL.tries3, sub: "compare" },
      ]}
    />
  );
}

/**
 * Under the composer when a worktree is picked: the branch name (Claude's unless typed) and, for
 * tries, a model and effort for each.
 */
export function WorkspaceOptions({ value, onChange, settings, machine, base }: { value: Workspace; onChange: (w: Workspace) => void; settings: SessionSettings; machine: string; base: string | null }) {
  const agent = useAgentName();
  const list = useModels(machine);
  const n = value.kind === "tries3" ? 3 : value.kind === "tries2" ? 2 : 0;
  // Fill in tries the first time: the composer's pick, then other models, then other efforts.
  useEffect(() => {
    if (!n || !list || value.tries.length >= n) return;
    onChange({ ...value, tries: defaultTries(n, settings, list, value.tries) });
  }, [n, list, value, settings, onChange]);
  if (value.kind === "here") return null;
  return (
    <div className="wt-options">
      <label className="wt-branch">
        <span className="wt-branch-k">Branch</span>
        <span className="wt-branch-field">
          <span className="wt-branch-pre" aria-hidden="true">
            clod/
          </span>
          <input
            value={value.branch}
            onChange={(e) => onChange({ ...value, branch: e.target.value })}
            placeholder={`${agent} picks a name`}
            aria-label="Branch name"
            spellCheck={false}
            autoCapitalize="off"
          />
          {n > 0 && (
            <span className="wt-branch-pre" aria-hidden="true">
              -1, -2{n === 3 ? ", -3" : ""}
            </span>
          )}
        </span>
      </label>
      {n > 0 && (
        <div className="wt-tries" role="group" aria-label="Each try">
          {Array.from({ length: n }, (_, i) => (
            <div className="wt-try-pick" key={i}>
              <span className="wt-try-k">Try {i + 1}</span>
              <ModelPicker
                machine={machine}
                settings={value.tries[i] ?? settings}
                onChange={(s) => {
                  const tries = [...value.tries];
                  tries[i] = { ...s, mode: settings.mode };
                  onChange({ ...value, tries });
                }}
              />
            </div>
          ))}
        </div>
      )}
      <p className="wt-hint">
        {n
          ? `The same message starts ${n} sessions, each in its own worktree from the last commit on ${base ?? "this branch"}. You'll see them side by side.`
          : `A copy of the repository on its own branch, from the last commit on ${base ?? "this branch"}; changes not committed here stay here. Merge it back or open a pull request from the Git card.`}
      </p>
    </div>
  );
}

function defaultTries(n: number, settings: SessionSettings, list: NonNullable<ReturnType<typeof useModels>>, have: SessionSettings[]): SessionSettings[] {
  const first = effective(settings, list);
  const out: SessionSettings[] = have.length ? [...have] : [{ ...settings }];
  const used = new Set(out.map((s) => s.model ?? first.value));
  const others = list.models.filter((m) => m.value !== "default" && !used.has(m.value));
  while (out.length < n) {
    const next = others.shift();
    if (next) out.push({ model: next.value, mode: settings.mode });
    else {
      // One model only: vary the effort instead.
      const efforts = first.model?.efforts ?? [];
      const effort = efforts[(efforts.indexOf(first.effort ?? efforts[0]) + out.length) % Math.max(1, efforts.length)];
      out.push({ ...settings, ...(effort ? { effort } : {}) });
    }
  }
  return out.slice(0, n);
}

/** "Opus 4.7 · High": how a try is told apart in the sidebar and the compare view. */
export function tryLabel(s: SessionSettings, list: ReturnType<typeof useModels>): string {
  const now = effective(s, list);
  const model = now.model ? shortName(now.model) : now.value === "default" ? "Default model" : now.value;
  return now.effort ? `${model} · ${EFFORT_LABEL[now.effort]}` : model;
}

/** What the "start" message carries for the workspace picked, or nothing for this folder. */
export function worktreeAsk(w: Workspace, list: ReturnType<typeof useModels>): { branch?: string; tries?: (SessionSettings & { label: string })[] } | undefined {
  if (w.kind === "here") return undefined;
  const branch = w.branch.trim() || undefined;
  if (w.kind === "worktree") return { branch };
  const n = w.kind === "tries3" ? 3 : 2;
  return { branch, tries: w.tries.slice(0, n).map((s) => ({ ...s, label: tryLabel(s, list) })) };
}

export const startLabel = (w: Workspace) => (w.kind === "tries2" ? "Start 2 tries" : w.kind === "tries3" ? "Start 3 tries" : w.kind === "worktree" ? "Start in a worktree" : "Start session");

// ---- Sidebar ----

export function WorktreeRowTag({ tag }: { tag: WorktreeTag }) {
  const t = tag.try;
  const title = `${tag.gone ? "Worktree removed: " : "In a worktree: "}${tag.branch ?? tag.name}${t ? ` (try ${t.index} of ${t.of}, ${t.label})` : ""}${tag.clod ? "" : ", made by Claude Code"}`;
  return (
    <span className={`wt-tag ${tag.gone ? "gone" : ""}`} title={title}>
      <FolderGit2 size={11} strokeWidth={1.75} aria-hidden="true" />
      {t ? (
        <>
          <span className="wt-tag-name">
            Try {t.index} of {t.of}
          </span>
          <span className="wt-tag-label">{t.label}</span>
        </>
      ) : (
        <span className="wt-tag-name">{tag.name}</span>
      )}
      {tag.gone && <span className="wt-tag-label">removed</span>}
    </span>
  );
}

// ---- The Git card's part ----

export function WorktreeSection({
  sessionId,
  machine,
  refreshKey,
  onManage,
  onCommit,
  onDone,
}: {
  sessionId: string;
  machine: string;
  refreshKey: string;
  /** Opens the list of the repository's worktrees. */
  onManage: (cwd: string) => void;
  onCommit: () => void;
  /** After a merge, so git status reads again. */
  onDone: () => void;
}) {
  const [data, setData] = useState<{ worktree: WorktreeState | null; count?: number; tries?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    worktreeApi
      .ofSession(sessionId)
      .then(setData)
      .catch(() => setData(null));
  }, [sessionId]);
  useEffect(load, [load, refreshKey]);
  if (!data) return null;
  const w = data.worktree;
  if (!w) {
    if (!data.count) return null;
    return (
      <div className="git-rows">
        <button className="git-row" onClick={() => onManage("")}>
          <FolderGit2 size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="git-row-main">
            {data.count} {data.count === 1 ? "worktree" : "worktrees"} of this repository
          </span>
          <span className="git-row-end">Show</span>
        </button>
      </div>
    );
  }
  const merge = async () => {
    setBusy(true);
    try {
      const r = await worktreeApi.merge(sessionId);
      toast({ text: `Merged ${r.commits} ${r.commits === 1 ? "commit" : "commits"} into ${r.base}${r.how === "fast-forward" ? "" : " with a merge commit"}` });
      load();
      onDone();
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message, timeoutMs: 10_000 });
    } finally {
      setBusy(false);
    }
  };
  const why = w.dirty ? "Commit first." : !w.base ? "Its starting branch isn't known." : !w.toMerge ? (w.merged ? `Already in ${w.base}.` : "Nothing to merge yet.") : "";
  return (
    <div className="wt-box" aria-label="Worktree">
      <div className="wt-box-head">
        <FolderGit2 size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="wt-box-title">
          Worktree of <b>{folderName(w.main)}</b>
          {w.base && (
            <>
              {" "}
              from <span className="mono">{w.base}</span>
            </>
          )}
        </span>
        {w.try && (
          <span className="wt-pill" title={w.try.label}>
            Try {w.try.index} of {w.try.of}
          </span>
        )}
      </div>
      <p className="git-muted">{worktreeNote(w)}</p>
      <div className="wt-box-acts">
        {w.dirty > 0 ? (
          <button className="btn sm" onClick={onCommit}>
            Commit first
          </button>
        ) : (
          <button className="btn sm" onClick={merge} disabled={busy || Boolean(why)} title={why || `Bring ${w.toMerge} ${w.toMerge === 1 ? "commit" : "commits"} into ${w.base}`}>
            {busy ? <LoaderCircle className="spin" size={14} strokeWidth={1.75} aria-hidden="true" /> : <GitMerge size={14} strokeWidth={1.75} aria-hidden="true" />}
            Merge into {w.base ?? "base"}
          </button>
        )}
        {w.try && (
          <button className="btn sm" onClick={() => openTries(machine, w.try!.group)}>
            <Columns3 size={14} strokeWidth={1.75} aria-hidden="true" />
            Compare the {data.tries ?? w.try.of} tries
          </button>
        )}
        <button className="btn sm muted" onClick={() => onManage(w.main)}>
          <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
          All worktrees{data.count ? ` (${data.count})` : ""}
        </button>
      </div>
    </div>
  );
}

// ---- Every worktree of a repository ----

type Listed = WorktreeState & { sessions: WorktreeSession[] };

export function WorktreesDialog({ machine, cwd, current, onClose, onOpen }: { machine: string; cwd: string; current?: string | null; onClose: () => void; onOpen: (sessionId: string) => void }) {
  const [list, setList] = useState<{ main: string; worktrees: Listed[] } | null>(null);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const load = useCallback(() => {
    worktreeApi
      .list(machine, cwd)
      .then((l) => (setList(l), setError("")))
      .catch((err: Error) => setError(err.message));
  }, [machine, cwd]);
  useEffect(load, [load]);

  const remove = async (w: Listed, force: boolean) => {
    setWorking(w.path);
    try {
      const r = await worktreeApi.remove(machine, w.path, force);
      toast({ text: `Removed ${w.name}${r.branch ? (r.branchDeleted ? ` and its branch ${r.branch}` : `. Its branch ${r.branch} is kept, since it has commits ${w.base ?? "the base"} doesn't`) : ""}` });
      setAsking(null);
      load();
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message, timeoutMs: 8000 });
    } finally {
      setWorking(null);
    }
  };
  const done = list?.worktrees.filter((w) => finished(w)) ?? [];
  const removeDone = async () => {
    for (const w of done) await remove(w, false);
  };

  return (
    <Modal title={list ? `Worktrees of ${folderName(list.main)}` : "Worktrees"} onClose={onClose} wide>
      <div className="git-dlg-body wt-dlg">
        <p className="git-muted">
          Each worktree is a copy of the repository on its own branch, in <code>.claude/worktrees</code>. Removing one deletes its folder; its branch goes too once it's merged.
        </p>
        {error && <p className="git-note error">{error}</p>}
        {!list && !error && (
          <p className="git-muted">
            <LoaderCircle className="spin" size={13} strokeWidth={1.75} aria-hidden="true" /> Reading worktrees…
          </p>
        )}
        {list && !list.worktrees.length && <p className="git-muted">No worktrees. Pick "New worktree" on New session to start one.</p>}
        {done.length > 1 && (
          <button className="btn sm wt-tidy" onClick={removeDone} disabled={Boolean(working)}>
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
            Remove the {done.length} that are finished
          </button>
        )}
        <ul className="wt-list">
          {list?.worktrees.map((w) => {
            const live = w.sessions.find((s) => s.status && s.status !== "idle");
            const here = current && w.sessions.some((s) => s.sessionId === current);
            return (
              <li key={w.path} className={`wt-item ${here ? "current" : ""}`}>
                <div className="wt-item-head">
                  <FolderGit2 size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span className="wt-item-name">{w.name}</span>
                  {w.try && <span className="wt-pill">Try {w.try.index}</span>}
                  {!w.clod && <span className="wt-pill quiet">Claude Code's</span>}
                  {finished(w) && !w.gone && (
                    <span className="wt-pill done">
                      <Check size={11} strokeWidth={2} aria-hidden="true" />
                      merged
                    </span>
                  )}
                  <span className="wt-item-when">{w.createdAt ? ago(w.createdAt) : ""}</span>
                </div>
                <p className="wt-item-sub">
                  {w.branch && <span className="mono">{w.branch}</span>}
                  <span className={w.dirty ? "warn" : ""}>{worktreeNote(w)}</span>
                </p>
                {w.sessions.length > 0 && (
                  <ul className="wt-sessions">
                    {w.sessions.slice(0, 3).map((s) => {
                      const st = stateOf(s.status, Boolean(s.status));
                      return (
                        <li key={s.sessionId}>
                          <button className="wt-session" onClick={() => (onOpen(s.sessionId), onClose())}>
                            <span className="wt-session-title">{s.title || "This session"}</span>
                            {st && st !== "input" ? <StatusLabel state={st} /> : <span className="wt-item-when">{ago(s.lastModified)}</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {asking === w.path ? (
                  <div className="wt-confirm" role="alert">
                    <TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {w.dirty} {w.dirty === 1 ? "file isn't" : "files aren't"} committed. Removing {w.name} loses {w.dirty === 1 ? "it" : "them"}.
                    </span>
                    <button className="btn sm danger" onClick={() => remove(w, true)} disabled={Boolean(working)}>
                      Remove anyway
                    </button>
                    <button className="btn sm muted" onClick={() => setAsking(null)}>
                      Keep it
                    </button>
                  </div>
                ) : (
                  <div className="wt-item-acts">
                    <button
                      className="btn sm muted"
                      disabled={Boolean(live) || Boolean(working)}
                      title={live ? "A session is working in it." : undefined}
                      onClick={() => (w.dirty ? setAsking(w.path) : remove(w, false))}
                    >
                      {working === w.path ? <LoaderCircle className="spin" size={14} strokeWidth={1.75} aria-hidden="true" /> : <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                      {w.gone ? "Tidy away" : "Remove"}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}

// ---- Compare tries ----

export function TriesView({
  machine,
  group,
  sessions,
  onOpen,
  onMenu,
}: {
  machine: string;
  group: string;
  /** The sidebar's rows, for live status without asking again. */
  sessions: (SessionSummary & { machine: string })[];
  onOpen: (sessionId: string, panel?: string) => void;
  onMenu: () => void;
}) {
  const [data, setData] = useState<Tries | null>(null);
  const [error, setError] = useState("");
  const [keeping, setKeeping] = useState<Try | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    worktreeApi
      .tries(machine, group)
      .then((d) => (setData(d), setError("")))
      .catch((err: Error) => setError(err.message));
  }, [machine, group]);
  // Live status from the sidebar's rows; the tries' files and replies are read again as they move.
  const statusOf = useCallback(
    (t: Try) => {
      const row = t.session ? sessions.find((s) => s.sessionId === t.session!.sessionId && s.machine === machine) : sessions.find((s) => s.machine === machine && s.cwd === t.path);
      return { status: row?.status ?? t.session?.status ?? null, live: Boolean(row?.live), id: row?.sessionId ?? t.session?.sessionId ?? null };
    },
    [sessions, machine],
  );
  const moving = data?.tries.some((t) => {
    const s = statusOf(t).status;
    return !t.session || s === "running" || s === "waiting";
  });
  const pulse = useMemo(() => sessions.filter((s) => s.machine === machine).map((s) => `${s.sessionId}:${s.status}:${s.lastModified}`).join("|"), [sessions, machine]);
  useEffect(load, [load, pulse]);
  useEffect(() => {
    if (!moving) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [moving, load]);

  const keep = async (t: Try) => {
    setBusy(true);
    try {
      const r = await worktreeApi.keep(machine, group, t.path);
      const kept = r.removed.filter((x) => x.branch && !x.branchDeleted).map((x) => x.branch);
      toast({ text: `Kept try ${t.try?.index}. Removed the other ${r.removed.length === 1 ? "one" : r.removed.length}${kept.length ? `; ${kept.join(", ")} kept, since ${kept.length === 1 ? "it has" : "they have"} commits` : ""}.` });
      setKeeping(null);
      const id = statusOf(t).id;
      if (id) onOpen(id);
      else load();
    } catch (err) {
      toast({ kind: "error", text: (err as Error).message, timeoutMs: 8000 });
    } finally {
      setBusy(false);
    }
  };

  const n = data?.tries.length ?? 0;
  return (
    <section className="convo">
      <header className="topbar">
        <MenuButton onClick={onMenu} />
        <div className="crumb wt-crumb">
          <h1 className="crumb-title">{n ? `${n} tries` : "Tries"}</h1>
          {data && (
            <span className="wt-crumb-sub" title={data.main}>
              {folderName(data.main)}
              {data.base ? ` · from ${data.base}` : ""}
            </span>
          )}
        </div>
      </header>
      <div className="scroll">
        <div className="wt-compare-wrap">
          {error && <p className="banner error">{error}</p>}
          {!data && !error && (
            <p className="git-muted">
              <LoaderCircle className="spin" size={13} strokeWidth={1.75} aria-hidden="true" /> Reading the tries…
            </p>
          )}
          {data?.prompt && <blockquote className="wt-prompt">{data.prompt}</blockquote>}
          {data && (
            <div className={`wt-compare n${n}`}>
              {data.tries.map((t) => {
                const live = statusOf(t);
                const st = stateOf(live.status, live.live);
                const top = t.changes.files.slice(0, 8);
                return (
                  <article className="wt-col" key={t.path} aria-label={`Try ${t.try?.index}`}>
                    <div className="wt-col-head">
                      <span className="wt-col-n">Try {t.try?.index}</span>
                      <span className="wt-col-label">{t.try?.label}</span>
                      {st ? <StatusLabel state={st} /> : t.session ? <span className="wt-done">Done</span> : <span className="wt-done">Starting…</span>}
                    </div>
                    <p className="wt-col-branch mono">{t.branch}</p>
                    {t.gone ? (
                      <p className="git-muted">Its worktree was removed.</p>
                    ) : (
                      <>
                        <dl className="wt-stats">
                          <div>
                            <dt>Files</dt>
                            <dd>{t.changes.files.length}</dd>
                          </div>
                          <div>
                            <dt>Lines</dt>
                            <dd>
                              <span className="add-n">+{t.changes.added}</span> <span className="del-n">−{t.changes.removed}</span>
                            </dd>
                          </div>
                          <div>
                            <dt>Commits</dt>
                            <dd>{t.commits}</dd>
                          </div>
                        </dl>
                        {top.length > 0 ? (
                          <ul className="wt-files">
                            {top.map((f) => (
                              <li key={f.path}>
                                <span className={`wt-f-st ${f.status}`}>{f.status === "A" ? "new" : f.status === "D" ? "gone" : ""}</span>
                                <span className="wt-f-path" title={f.path}>
                                  {f.path}
                                </span>
                                <span className="wt-f-n">
                                  <span className="add-n">+{f.added}</span> <span className="del-n">−{f.removed}</span>
                                </span>
                              </li>
                            ))}
                            {t.changes.files.length > top.length && <li className="wt-f-more">and {t.changes.files.length - top.length} more</li>}
                          </ul>
                        ) : (
                          <p className="git-muted">No files changed yet.</p>
                        )}
                      </>
                    )}
                    <Reply text={t.reply} waiting={!t.session} />
                    <div className="wt-col-acts">
                      <button className="btn sm" disabled={!live.id} onClick={() => live.id && onOpen(live.id)}>
                        <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
                        Open
                      </button>
                      <button className="btn sm muted" disabled={!live.id || !t.changes.files.length} onClick={() => live.id && onOpen(live.id, "diff")}>
                        Diff
                      </button>
                      {n > 1 && (
                        <button className="btn sm primary wt-keep" disabled={busy || t.gone} onClick={() => setKeeping(t)}>
                          <Check size={14} strokeWidth={1.75} aria-hidden="true" />
                          Keep this one
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {keeping && data && (
        <Modal title={`Keep try ${keeping.try?.index}?`} onClose={() => setKeeping(null)}>
          <div className="git-dlg-body wt-dlg">
            <p>
              The other {n - 1 === 1 ? "try's worktree" : `${n - 1} tries' worktrees`} will be removed, with any files they didn't commit. Commits stay on their branches.
            </p>
            <ul className="wt-gone-list">
              {data.tries
                .filter((t) => t.path !== keeping.path)
                .map((t) => (
                  <li key={t.path}>
                    <span className="mono">{t.branch}</span> · {t.try?.label}
                    {t.dirty ? <span className="warn"> · {t.dirty} not committed</span> : null}
                  </li>
                ))}
            </ul>
          </div>
            <div className="git-dlg-foot">
              <button className="btn sm muted" onClick={() => setKeeping(null)}>
                Cancel
              </button>
              <button className="btn sm primary" onClick={() => keep(keeping)} disabled={busy}>
                {busy && <LoaderCircle className="spin" size={14} strokeWidth={1.75} aria-hidden="true" />}
                Keep try {keeping.try?.index}
              </button>
            </div>
        </Modal>
      )}
    </section>
  );
}

/** Claude's last words in a try, faded at the bottom only when they run past the box. */
function Reply({ text, waiting }: { text: string; waiting: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 4);
  }, [text]);
  return (
    <div ref={ref} className={`wt-reply ${long ? "long" : ""}`}>
      {text ? <Markdown text={text} /> : <p className="git-muted">{waiting ? "Starting…" : "No reply yet."}</p>}
    </div>
  );
}
