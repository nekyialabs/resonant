import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import "../git.css";
import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  CircleDashed,
  CircleX,
  CloudDownload,
  CloudUpload,
  ExternalLink,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide-react";
import { checksSummary, compareUrl, gitApi, nextStep, type GitFile, type GitStatus, type PullRequest } from "../gitApi";
import { refreshGit, useGitStatus } from "../gitStore";
import { setDiffSource } from "./ChangesPanel";
import { toast } from "./ui/toast";
import { useThumb } from "./ui/thumb";
import { useAgentName } from "../agent";
import { sessionMachine } from "../api";
import { openSession } from "../worktreeApi";
import { WorktreeSection, WorktreesDialog } from "./Worktrees";

// Git from the page (SOTA chunk 6, after T3 Code's Git button and commit dialog):
// - a branch chip in the session header: branch, commits to push or pull, files not committed,
//   and a pull request chip with its checks once there is one;
// - the Git card it opens: where the branch stands, the pull request and its checks, and the one
//   next step (Commit, push and open PR / Push / Pull / Open pull request) with the others below;
// - the commit dialog (pick files, a message Claude drafts, then push and open a PR) and the
//   pull request dialog (title and description Claude drafts, base branch, draft).
// On a phone the header chip is hidden; the details card's branch row opens the card as a sheet.

interface Options {
  sessionId: string;
  /** Changes when files may have: a turn ending, an edit landing. */
  refreshKey: string;
  /** The branch Claude Code recorded, shown until git answers. */
  branch: string | null;
  /** Which computer the session runs on, for "sign in to gh on …". */
  machineName?: string | null;
  /** Opens a side panel tab (the Diff tab). */
  onPanel: (panel: string) => void;
  /** The session works in a git worktree: the chip shows a worktree, not just a branch. */
  inWorktree?: boolean;
}

type Dialog = { kind: "commit"; then?: "none" | "push" | "pr" } | { kind: "pr" } | { kind: "worktrees"; cwd: string };

export function useGitControls({ sessionId, refreshKey, branch, machineName, onPanel, inWorktree }: Options) {
  const { status, error, loading } = useGitStatus(sessionId, refreshKey);
  const [card, setCard] = useState<null | { at: DOMRect | null }>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [working, setWorking] = useState("");
  const chipRef = useRef<HTMLButtonElement>(null);

  const openCard = useCallback((anchor?: HTMLElement | null) => {
    void refreshGit(sessionId);
    setCard({ at: anchor ? anchor.getBoundingClientRect() : null });
  }, [sessionId]);

  // The Diff tab's Commit button and others ask through an event.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; what: "card" | "commit" | "pr" }>).detail;
      if (d?.sessionId !== sessionId) return;
      if (d.what === "card") openCard(chipRef.current?.offsetParent ? chipRef.current : null);
      else {
        setCard(null);
        setDialog(d.what === "pr" ? { kind: "pr" } : { kind: "commit" });
      }
    };
    window.addEventListener("clod:git", on);
    return () => window.removeEventListener("clod:git", on);
  }, [sessionId, openCard]);

  const run = useCallback(
    async (what: "push" | "pull", then?: "none" | "pr") => {
      setWorking(what === "push" ? "Pushing" : "Pulling");
      try {
        if (what === "push") {
          const r = await gitApi.push(sessionId);
          toast({ text: `Pushed ${r.branch} to ${r.upstream}` });
        } else {
          const r = await gitApi.pull(sessionId);
          toast({ text: `Pulled the latest ${r.branch}` });
        }
        await refreshGit(sessionId, true);
        if (then === "pr") setDialog({ kind: "pr" });
      } catch (err) {
        toast({ kind: "error", text: (err as Error).message, timeoutMs: 8000 });
      } finally {
        setWorking("");
      }
    },
    [sessionId],
  );

  const st = status?.repo ? status : null;
  const shownBranch = st ? st.branch : branch;
  const chip = shownBranch || st ? (
    <span className="git-chips">
      <button
        ref={chipRef}
        className="git-chip"
        aria-haspopup="dialog"
        aria-expanded={Boolean(card)}
        aria-label={chipLabel(st, shownBranch)}
        onClick={(e) => (card ? setCard(null) : openCard(e.currentTarget))}
      >
        {inWorktree ? <FolderGit2 size={11} strokeWidth={1.75} aria-hidden="true" className="git-wt-ic" /> : <GitBranch size={11} strokeWidth={1.75} aria-hidden="true" />}
        <span className="git-name">{shownBranch ?? `detached at ${st?.head ?? "?"}`}</span>
        {st && st.ahead > 0 && (
          <span className="git-ab" aria-hidden="true">
            <ArrowUp size={10} strokeWidth={2} />
            {st.ahead}
          </span>
        )}
        {st && st.behind > 0 && (
          <span className="git-ab behind" aria-hidden="true">
            <ArrowDown size={10} strokeWidth={2} />
            {st.behind}
          </span>
        )}
        {st && st.files.length > 0 && (
          <span className="git-dirty" aria-hidden="true">
            <span className="git-dot" />
            {st.files.length + st.moreFiles}
          </span>
        )}
      </button>
      {st?.pr && <PrChip pr={st.pr} onOpen={(el) => openCard(el)} />}
      {working && (
        <span className="git-working" role="status">
          {working}…
        </span>
      )}
    </span>
  ) : null;

  const host = (
    <>
      {card && (
        <GitCard
          status={st}
          error={error}
          loading={loading}
          at={card.at}
          machineName={machineName}
          working={working}
          onClose={() => setCard(null)}
          onReview={(source) => {
            setCard(null);
            setDiffSource(sessionId, source);
            onPanel("diff");
          }}
          onCommit={(then) => (setCard(null), setDialog({ kind: "commit", then }))}
          onPr={() => (setCard(null), setDialog({ kind: "pr" }))}
          onRun={(what, then) => (setCard(null), void run(what, then))}
          worktree={
            st ? (
              <WorktreeSection
                sessionId={sessionId}
                machine={sessionMachine(sessionId)}
                refreshKey={`${refreshKey}:${st.head}:${st.files.length}`}
                onManage={(cwd) => (setCard(null), setDialog({ kind: "worktrees", cwd: cwd || st.root || "" }))}
                onCommit={() => (setCard(null), setDialog({ kind: "commit" }))}
                onDone={() => void refreshGit(sessionId, true)}
              />
            ) : null
          }
        />
      )}
      {dialog?.kind === "worktrees" && dialog.cwd && (
        <WorktreesDialog
          machine={sessionMachine(sessionId)}
          cwd={dialog.cwd}
          current={sessionId}
          onClose={() => setDialog(null)}
          onOpen={(id) => openSession(sessionMachine(sessionId), id)}
        />
      )}
      {dialog?.kind === "commit" && st && (
        <CommitDialog
          sessionId={sessionId}
          status={st}
          then={dialog.then}
          onClose={() => setDialog(null)}
          onDone={(then) => {
            if (then === "pr") setDialog({ kind: "pr" });
            else setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "pr" && st && <PrDialog sessionId={sessionId} status={st} machineName={machineName} onClose={() => setDialog(null)} />}
    </>
  );

  return { chip, host, status: st, openCard: () => openCard(chipRef.current?.offsetParent ? chipRef.current : null) };
}

function chipLabel(st: GitStatus | null, branch: string | null) {
  const parts = [`Git: ${branch ?? "no branch"}`];
  if (st?.ahead) parts.push(`${st.ahead} to push`);
  if (st?.behind) parts.push(`${st.behind} to pull`);
  if (st?.files.length) parts.push(`${st.files.length + st.moreFiles} not committed`);
  return parts.join(", ");
}

function PrChip({ pr, onOpen }: { pr: PullRequest; onOpen: (el: HTMLElement) => void }) {
  const c = checksSummary(pr);
  const Icon = pr.state === "MERGED" ? GitMerge : pr.state === "CLOSED" ? GitPullRequestClosed : pr.draft ? GitPullRequestDraft : GitPullRequest;
  return (
    <button
      className={`git-chip git-pr ${pr.state.toLowerCase()} ${c.tone}`}
      aria-label={`Pull request #${pr.number}, ${pr.state === "OPEN" ? (pr.draft ? "draft" : "open") : pr.state.toLowerCase()}, ${c.text}`}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      <Icon size={11} strokeWidth={1.75} aria-hidden="true" />#{pr.number}
      {pr.state === "OPEN" && c.tone !== "none" && <span className={`git-ci ${c.tone}`} aria-hidden="true" />}
    </button>
  );
}

// ---- The card ----

function GitCard({
  status: st,
  error,
  loading,
  at,
  machineName,
  working,
  onClose,
  onReview,
  onCommit,
  onPr,
  onRun,
  worktree,
}: {
  /** The worktree part (components/Worktrees.tsx). */
  worktree?: ReactNode;
  status: GitStatus | null;
  error: string;
  loading: boolean;
  at: DOMRect | null;
  machineName?: string | null;
  working: string;
  onClose: () => void;
  onReview: (source: "uncommitted" | "branch") => void;
  onCommit: (then?: "none" | "push" | "pr") => void;
  onPr: () => void;
  onRun: (what: "push" | "pull", then?: "none" | "pr") => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const sheet = !at || window.matchMedia("(max-width: 760px)").matches;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest?.(".git-chip")) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [onClose]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button.primary, button")?.focus({ preventScroll: true });
  }, []);

  const style = !sheet && at ? { top: at.bottom + 6, left: Math.max(12, Math.min(at.left - 8, window.innerWidth - 352)) } : undefined;
  const step = st ? nextStep(st) : null;
  const compare = st ? compareUrl(st) : null;
  const added = st?.files.reduce((n, f) => n + f.added, 0) ?? 0;
  const removed = st?.files.reduce((n, f) => n + f.removed, 0) ?? 0;
  const hasPr = st?.pr?.state === "OPEN";

  const primary = () => {
    if (!step || !st) return;
    if (step.kind === "commit") onCommit(step.then);
    else if (step.kind === "push") onRun("push", step.then);
    else if (step.kind === "pull") onRun("pull");
    else if (step.kind === "pr") onPr();
  };

  const body = (
    <div ref={ref} className={`git-card ${sheet ? "sheet" : ""}`} style={style} role="dialog" aria-labelledby={titleId} aria-modal={sheet || undefined}>
      {!st ? (
        <p className="git-muted">{error ? `Couldn't read git: ${error}` : loading ? "Reading git…" : "This folder isn't in a git repository."}</p>
      ) : (
        <>
          <div className="git-head">
            <GitBranch size={15} strokeWidth={1.75} aria-hidden="true" />
            <div className="git-head-text">
              <h2 id={titleId} className="git-branch-name">
                {st.branch ?? `Detached at ${st.head}`}
              </h2>
              <p className="git-muted">{whereItStands(st)}</p>
            </div>
            {sheet && (
              <button className="btn icon sm muted" aria-label="Close" onClick={onClose}>
                <X size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="git-rows">
            <button className="git-row" onClick={() => onReview("uncommitted")} disabled={!st.files.length}>
              <FileDiff size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="git-row-main">{st.files.length ? `${st.files.length + st.moreFiles} ${st.files.length === 1 ? "file" : "files"} not committed` : "Nothing to commit"}</span>
              {st.files.length > 0 && (
                <span className="git-row-end">
                  <span className="add-n">+{added}</span> <span className="del-n">−{removed}</span>
                </span>
              )}
            </button>
            {!st.onDefault && st.defaultBranch && st.aheadOfDefault > 0 && (
              <button className="git-row" onClick={() => onReview("branch")}>
                <GitCommitHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
                <span className="git-row-main">
                  {st.aheadOfDefault} {st.aheadOfDefault === 1 ? "commit" : "commits"} not on {st.defaultBranch}
                </span>
                <span className="git-row-end">Whole branch</span>
              </button>
            )}
          </div>

          {worktree}

          {st.pr && <PrSection pr={st.pr} />}

          {st.busy && (
            <p className="git-note warn">
              <TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true" />A {st.busy} is part way through. Finish it in a terminal.
            </p>
          )}

          <div className="git-actions">
            {step && step.kind !== "none" ? (
              <button className="btn sm primary git-main" onClick={primary} disabled={Boolean(working)}>
                {stepIcon(step)}
                {step.label}
              </button>
            ) : (
              step && <p className="git-muted git-why">{step.why}</p>
            )}
            <div className="git-more" role="group" aria-label="Other git actions">
              <MoreButton label="Commit…" Icon={GitCommitHorizontal} why={!st.files.length ? "Nothing to commit." : st.busy ? `A ${st.busy} is part way through.` : ""} run={() => onCommit("none")} />
              <MoreButton
                label="Push"
                Icon={CloudUpload}
                why={!st.branch ? "No branch is checked out." : !st.remote ? "This repository has no remote." : st.behind ? "Pull first." : st.upstream && !st.ahead ? "Nothing to push." : ""}
                run={() => onRun("push", "none")}
              />
              <MoreButton label="Pull" Icon={CloudDownload} why={!st.upstream ? "This branch isn't on the remote yet." : !st.behind ? "Already up to date." : ""} run={() => onRun("pull")} />
              <MoreButton
                label="Pull request…"
                Icon={GitPullRequest}
                why={hasPr ? "This branch has one already." : st.onDefault ? `You're on ${st.branch}.` : !st.aheadOfDefault ? `Nothing here that ${st.defaultBranch ?? "the base"} doesn't have.` : !st.upstream ? "Push first." : st.gh !== "ready" && !compare ? "This repository isn't on GitHub." : ""}
                run={onPr}
              />
            </div>
          </div>
          {st.gh !== "ready" && st.gh !== "not-github" && !hasPr && (
            <p className="git-muted small">
              {st.gh === "missing" ? "The GitHub command line (gh) isn't installed" : "gh isn't signed in"}
              {machineName ? ` on ${machineName}` : " on this computer"}, so Pull request opens GitHub in a new tab. Run <code>gh auth login</code> there to open them from here.
            </p>
          )}
        </>
      )}
    </div>
  );
  return sheet ? (
    <div className="git-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      {body}
    </div>
  ) : (
    body
  );
}

function stepIcon(step: ReturnType<typeof nextStep> | null) {
  const p = { size: 14, strokeWidth: 1.75, "aria-hidden": true as const };
  if (!step) return null;
  if (step.kind === "commit") return <GitCommitHorizontal {...p} />;
  if (step.kind === "push") return <CloudUpload {...p} />;
  if (step.kind === "pull") return <CloudDownload {...p} />;
  if (step.kind === "pr") return <GitPullRequest {...p} />;
  return <GitCommitHorizontal {...p} />;
}

function MoreButton({ label, Icon, why, run }: { label: string; Icon: typeof GitBranch; why: string; run: () => void }) {
  return (
    <button className="btn xs muted" onClick={run} aria-disabled={Boolean(why) || undefined} data-tip={why || undefined} onClickCapture={(e) => why && (e.preventDefault(), e.stopPropagation())}>
      <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
      {label}
      {why && <span className="sr-only"> ({why})</span>}
    </button>
  );
}

function whereItStands(st: GitStatus): string {
  const bits: string[] = [];
  if (!st.branch) bits.push("No branch checked out");
  else if (st.onDefault) bits.push("The default branch");
  else if (st.defaultBranch) bits.push(`From ${st.defaultBranch}`);
  if (!st.remote) bits.push("no remote");
  else if (!st.upstream && st.branch) bits.push("not pushed yet");
  else if (st.upstream) {
    if (st.ahead && st.behind) bits.push(`${st.ahead} to push, ${st.behind} to pull`);
    else if (st.ahead) bits.push(`${st.ahead} to push`);
    else if (st.behind) bits.push(`${st.behind} to pull`);
    else bits.push(`up to date with ${st.upstream}`);
  }
  return bits.join(" · ");
}

function PrSection({ pr }: { pr: PullRequest }) {
  const c = checksSummary(pr);
  const [open, setOpen] = useState(pr.checks.failed > 0);
  const Icon = pr.state === "MERGED" ? GitMerge : pr.state === "CLOSED" ? GitPullRequestClosed : pr.draft ? GitPullRequestDraft : GitPullRequest;
  const stateText = pr.state === "MERGED" ? "Merged" : pr.state === "CLOSED" ? "Closed" : pr.draft ? "Draft" : "Open";
  return (
    <div className="git-pr-box">
      <a className="git-pr-head" href={pr.url} target="_blank" rel="noreferrer">
        <Icon size={14} strokeWidth={1.75} aria-hidden="true" className={`git-pr-ic ${pr.state.toLowerCase()}`} />
        <span className="git-pr-title">
          <span className="git-pr-n">#{pr.number}</span> {pr.title}
        </span>
        <span className={`git-pill ${pr.draft && pr.state === "OPEN" ? "draft" : pr.state.toLowerCase()}`}>{stateText}</span>
        <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" className="git-ext" />
      </a>
      {pr.checks.list.length > 0 && (
        <>
          <button className={`git-checks-sum ${c.tone}`} aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className={`git-ci ${c.tone}`} aria-hidden="true" />
            <span>
              {c.text}
              {pr.checks.passed > 0 && c.tone !== "passed" ? ` · ${pr.checks.passed} passed` : ""}
            </span>
            <span className="git-muted">{open ? "Hide" : "Show"}</span>
          </button>
          {open && (
            <ul className="git-checks">
              {pr.checks.list.map((k, i) => (
                <li key={i} className={k.state}>
                  {k.state === "passed" ? (
                    <CircleCheck size={13} strokeWidth={1.75} aria-label="passed" />
                  ) : k.state === "failed" ? (
                    <CircleX size={13} strokeWidth={1.75} aria-label="failed" />
                  ) : (
                    <CircleDashed size={13} strokeWidth={1.75} aria-label={k.state === "skipped" ? "skipped" : "running"} className={k.state === "pending" ? "spin-slow" : ""} />
                  )}
                  {k.url ? (
                    <a href={k.url} target="_blank" rel="noreferrer">
                      {k.name}
                    </a>
                  ) : (
                    <span>{k.name}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// ---- Dialogs ----

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, [onClose]);
  return (
    <div className="git-backdrop modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={`git-dlg ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby={id}>
        <div className="git-dlg-head">
          <h2 id={id}>{title}</h2>
          <button className="btn icon sm muted" aria-label="Close" onClick={onClose}>
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const STATUS_WORD: Record<GitFile["status"], string> = { M: "", A: "new", D: "deleted", R: "renamed", "?": "new", U: "conflict" };

/** A branch name from a commit subject: "Add the checkout page" → "add-the-checkout-page". */
export function branchFrom(subject: string): string {
  const slug = subject
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 6)
    .join("-");
  return slug || "my-changes";
}

function CommitDialog({ sessionId, status: st, then: initialThen, onClose, onDone }: { sessionId: string; status: GitStatus; then?: "none" | "push" | "pr"; onClose: () => void; onDone: (then: "none" | "push" | "pr") => void }) {
  const agent = useAgentName();
  const files = st.files;
  const [picked, setPicked] = useState<Set<string>>(() => new Set(files.filter((f) => f.status !== "U").map((f) => f.path)));
  const [message, setMessage] = useState("");
  const [drafted, setDrafted] = useState<"" | "drafting" | "claude" | "failed">("");
  const canPush = Boolean(st.remote) && st.behind === 0;
  const canPr = canPush && (st.gh === "ready" || Boolean(compareUrl(st))) && st.pr?.state !== "OPEN";
  const [then, setThen] = useState<"none" | "push" | "pr">(() => {
    const step = nextStep(st);
    const w = initialThen ?? (step.kind === "commit" ? step.then : "none");
    return w === "pr" && !canPr ? (canPush ? "push" : "none") : w === "push" && !canPush ? "none" : w;
  });
  const [newBranch, setNewBranch] = useState(st.onDefault && Boolean(st.remote));
  const [branchName, setBranchName] = useState("");
  const [branchTouched, setBranchTouched] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const thumb = useThumb<HTMLDivElement>();
  const draftSeq = useRef(0);

  const draft = useCallback(async () => {
    const seq = ++draftSeq.current;
    setDrafted("drafting");
    try {
      const r = await gitApi.draft(sessionId, "commit", [...picked]);
      if (seq !== draftSeq.current) return;
      if (r.byClaude && r.title) {
        setMessage(r.body ? `${r.title}\n\n${r.body}` : r.title);
        setDrafted("claude");
      } else setDrafted("failed");
    } catch {
      if (seq === draftSeq.current) setDrafted("failed");
    }
    // Only the first draft runs by itself; "Draft again" asks for another.
  }, [sessionId, picked]);
  useEffect(() => {
    void draft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!branchTouched && newBranch) setBranchName(branchFrom(message.split("\n")[0] ?? ""));
  }, [message, newBranch, branchTouched]);

  const chosen = files.filter((f) => picked.has(f.path));
  const added = chosen.reduce((n, f) => n + f.added, 0);
  const removed = chosen.reduce((n, f) => n + f.removed, 0);
  const all = chosen.length === files.length;
  const toggle = (p: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const submit = async () => {
    setError("");
    setBusy("Committing");
    try {
      const r = await gitApi.commit(sessionId, [...picked], message, newBranch ? branchName : undefined);
      toast({ text: `Committed ${r.files} ${r.files === 1 ? "file" : "files"} as ${r.sha}${newBranch ? ` on ${r.branch}` : ""}. ${agent} gets told with your next message.` });
      if (then !== "none") {
        setBusy("Pushing");
        const p = await gitApi.push(sessionId);
        toast({ text: `Pushed ${p.branch} to ${p.upstream}` });
      }
      await refreshGit(sessionId, true);
      onDone(then);
    } catch (err) {
      setError((err as Error).message);
      void refreshGit(sessionId, true);
    } finally {
      setBusy("");
    }
  };

  const label = then === "pr" ? "Commit, push and open PR" : then === "push" ? "Commit and push" : "Commit";
  const subject = message.split("\n")[0] ?? "";
  return (
    <Modal title="Commit changes" onClose={onClose} wide>
      <div className="git-dlg-body">
        <dl className="git-facts">
          <dt>Folder</dt>
          <dd className="mono">{st.root?.split(/[\\/]/).pop()}</dd>
          <dt>Branch</dt>
          <dd className="mono">
            {st.branch ?? `detached at ${st.head}`}
            {st.onDefault && <span className="git-warn-tag">default branch</span>}
          </dd>
        </dl>

        <fieldset className="git-files">
          <legend>
            <label className="git-check">
              <input
                type="checkbox"
                checked={all}
                ref={(el) => {
                  if (el) el.indeterminate = !all && chosen.length > 0;
                }}
                onChange={() => setPicked(all ? new Set() : new Set(files.map((f) => f.path)))}
              />
              Files
            </label>
            <span className="git-muted">
              {chosen.length} of {files.length + st.moreFiles}
            </span>
          </legend>
          <ul>
            {files.map((f) => (
              <li key={f.path} className={picked.has(f.path) ? "" : "off"}>
                <label className="git-check">
                  <input type="checkbox" checked={picked.has(f.path)} onChange={() => toggle(f.path)} />
                  <span className="git-file-path" title={f.path}>{`‎${f.path}‎`}</span>
                </label>
                {STATUS_WORD[f.status] && <span className={`git-file-tag ${f.status === "D" ? "gone" : f.status === "U" ? "warn" : ""}`}>{STATUS_WORD[f.status]}</span>}
                <span className="git-file-n">
                  {f.binary ? (
                    "binary"
                  ) : (
                    <>
                      {f.added > 0 && <span className="add-n">+{f.added}</span>} {f.removed > 0 && <span className="del-n">−{f.removed}</span>}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className="git-files-sum">
            <span className="add-n">+{added}</span> <span className="del-n">−{removed}</span>
          </p>
        </fieldset>

        <div className="git-field">
          <div className="git-field-head">
            <label htmlFor={`${sessionId}-msg`}>Message</label>
            <span className={`git-drafted ${drafted}`}>
              {drafted === "drafting" ? (
                <>
                  <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" className="pulse" />
                  {agent} is writing one…
                </>
              ) : drafted === "claude" ? (
                <>
                  <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
                  Drafted by {agent}
                </>
              ) : drafted === "failed" ? (
                `${agent} couldn't draft one. Write your own.`
              ) : null}
              {drafted !== "drafting" && (
                <button type="button" className="git-link" onClick={() => void draft()} disabled={!picked.size}>
                  {drafted === "claude" ? "Draft again" : `Ask ${agent}`}
                </button>
              )}
            </span>
          </div>
          <textarea
            id={`${sessionId}-msg`}
            className="git-input"
            rows={4}
            value={message}
            placeholder={drafted === "drafting" ? "" : "What this commit does, in one line. More below it if needed."}
            onChange={(e) => {
              setMessage(e.target.value);
              draftSeq.current++;
              if (drafted === "drafting") setDrafted("");
            }}
            onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy && picked.size && message.trim() && void submit()}
          />
          {subject.length > 72 && <p className="git-muted small">The first line is {subject.length} characters. Under 72 reads best on GitHub.</p>}
        </div>

        <div className="git-field">
          <label className="git-check">
            <input type="checkbox" checked={newBranch} onChange={(e) => setNewBranch(e.target.checked)} />
            Commit on a new branch
          </label>
          {st.onDefault && !newBranch && <p className="git-note warn small">This commits straight to {st.branch}.</p>}
          {newBranch && (
            <input
              className="git-input mono"
              aria-label="New branch name"
              value={branchName}
              onChange={(e) => (setBranchName(e.target.value), setBranchTouched(true))}
              spellCheck={false}
              autoCapitalize="off"
            />
          )}
        </div>

        <div className="git-field">
          <span className="git-label" id={`${sessionId}-then`}>
            After committing
          </span>
          <div className="seg git-then" role="radiogroup" aria-labelledby={`${sessionId}-then`} ref={thumb}>
            <button role="radio" aria-checked={then === "none"} onClick={() => setThen("none")}>
              Just commit
            </button>
            <button role="radio" aria-checked={then === "push"} onClick={() => setThen("push")} disabled={!canPush} title={!canPush ? (st.remote ? "Pull first" : "No remote") : undefined}>
              Push
            </button>
            <button role="radio" aria-checked={then === "pr"} onClick={() => setThen("pr")} disabled={!canPr} title={!canPr ? (st.pr?.state === "OPEN" ? "This branch has a pull request already" : "Can't open one here") : undefined}>
              Push and open PR
            </button>
          </div>
          {st.pr?.state === "OPEN" && then !== "none" && <p className="git-muted small">Pushing adds this to pull request #{st.pr.number}.</p>}
        </div>

        {error && (
          <p className="git-note error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="git-dlg-foot">
        {busy && (
          <span className="git-muted" role="status">
            {busy}…
          </span>
        )}
        <button className="btn sm" onClick={onClose} disabled={Boolean(busy)}>
          Cancel
        </button>
        <button className="btn sm primary" onClick={() => void submit()} disabled={!picked.size || !message.trim() || Boolean(busy) || (newBranch && !branchName.trim())} data-busy={busy ? true : undefined}>
          <GitCommitHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
          {label}
        </button>
      </div>
    </Modal>
  );
}

function PrDialog({ sessionId, status: st, machineName, onClose }: { sessionId: string; status: GitStatus; machineName?: string | null; onClose: () => void }) {
  const agent = useAgentName();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [base, setBase] = useState(st.defaultBranch ?? "main");
  const [isDraft, setIsDraft] = useState(false);
  const [drafted, setDrafted] = useState<"" | "drafting" | "claude" | "failed">("drafting");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const viaGitHub = st.gh !== "ready";
  const compare = useMemo(() => compareUrl({ ...st, defaultBranch: base || st.defaultBranch }), [st, base]);
  const seq = useRef(0);

  const draft = useCallback(async () => {
    const n = ++seq.current;
    setDrafted("drafting");
    try {
      const r = await gitApi.draft(sessionId, "pr");
      if (n !== seq.current) return;
      if (r.byClaude && r.title) {
        setTitle(r.title);
        setBody(r.body);
        setDrafted("claude");
      } else setDrafted("failed");
    } catch {
      if (n === seq.current) setDrafted("failed");
    }
  }, [sessionId]);
  useEffect(() => {
    if (!viaGitHub) void draft();
    else setDrafted("");
  }, [draft, viaGitHub]);

  const submit = async () => {
    setError("");
    setBusy(true);
    try {
      const r = await gitApi.pr(sessionId, title, body, base, isDraft);
      const n = "number" in r.pr ? `#${r.pr.number}` : "";
      toast({ text: `Opened pull request ${n}`.trim(), action: { label: "View", run: () => window.open(r.pr.url, "_blank", "noopener") }, timeoutMs: 8000 });
      await refreshGit(sessionId, true);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Open a pull request" onClose={onClose} wide>
      <div className="git-dlg-body">
        <div className="git-route mono">
          <GitPullRequest size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{st.branch}</span>
          <span className="git-muted" aria-hidden="true">
            →
          </span>
          <label className="sr-only" htmlFor={`${sessionId}-base`}>
            Into
          </label>
          <input id={`${sessionId}-base`} className="git-input mono git-base" value={base} onChange={(e) => setBase(e.target.value)} spellCheck={false} autoCapitalize="off" />
          <span className="git-muted">
            {st.aheadOfDefault} {st.aheadOfDefault === 1 ? "commit" : "commits"}
          </span>
        </div>
        {viaGitHub ? (
          <p className="git-note">
            {st.gh === "missing" ? "The GitHub command line (gh) isn't installed" : "gh isn't signed in"}
            {machineName ? ` on ${machineName}` : " on this computer"}, so GitHub opens in a new tab with this branch ready to compare. Run <code>gh auth login</code> there to open pull requests from here next time.
          </p>
        ) : (
          <>
            <div className="git-field">
              <div className="git-field-head">
                <label htmlFor={`${sessionId}-title`}>Title</label>
                <span className={`git-drafted ${drafted}`}>
                  {drafted === "drafting" ? (
                    <>
                      <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" className="pulse" />
                      {agent} is writing it…
                    </>
                  ) : drafted === "claude" ? (
                    <>
                      <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
                      Drafted by {agent}
                    </>
                  ) : drafted === "failed" ? (
                    `${agent} couldn't draft it. Write your own.`
                  ) : null}
                  {drafted !== "drafting" && (
                    <button type="button" className="git-link" onClick={() => void draft()}>
                      {drafted === "claude" ? "Draft again" : `Ask ${agent}`}
                    </button>
                  )}
                </span>
              </div>
              <input id={`${sessionId}-title`} className="git-input" value={title} onChange={(e) => (setTitle(e.target.value), seq.current++, drafted === "drafting" && setDrafted(""))} />
            </div>
            <div className="git-field">
              <label htmlFor={`${sessionId}-body`}>Description</label>
              <textarea id={`${sessionId}-body`} className="git-input" rows={7} value={body} onChange={(e) => (setBody(e.target.value), seq.current++, drafted === "drafting" && setDrafted(""))} />
            </div>
            <label className="git-check">
              <input type="checkbox" checked={isDraft} onChange={(e) => setIsDraft(e.target.checked)} />
              Open as a draft
            </label>
          </>
        )}
        {error && (
          <p className="git-note error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="git-dlg-foot">
        <button className="btn sm" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        {viaGitHub ? (
          <a className="btn sm primary" href={compare ?? undefined} target="_blank" rel="noreferrer" onClick={() => setTimeout(onClose, 0)} aria-disabled={!compare || undefined}>
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
            Continue on GitHub
          </a>
        ) : (
          <button className="btn sm primary" onClick={() => void submit()} disabled={!title.trim() || !base.trim() || busy} data-busy={busy || undefined}>
            <GitPullRequest size={14} strokeWidth={1.75} aria-hidden="true" />
            Open pull request
          </button>
        )}
      </div>
    </Modal>
  );
}
