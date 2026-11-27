import { useEffect, useMemo, useState } from "react";
import { Code, File, FileCode, FileText, Globe, Image, MessageSquare, Pin, PinOff, Search, User, Library } from "lucide-react";
import { folderName } from "../folders";
import { ARTIFACT_TAB, FILE_TAB, useWorkbench } from "../workbench";
import { pinKey, workbenchApi, type LibSummary, type Pin as PinT } from "../workbenchApi";
import { ListSkeleton } from "./ui/Skeleton";
import { Empty } from "./ui/Empty";
import { useAgentName } from "../agent";

// The Library tab: what's pinned, then every kept artifact on this computer, from every
// session, newest first. Replies pinned in this conversation come first; click one to
// scroll to it. Pinned artifacts and files also stay as tabs in every session's panel.

const TYPE_ICON = { html: FileCode, svg: Image, markdown: FileText, code: Code } as const;

export function LibraryPanel() {
  const agent = useAgentName();
  const wb = useWorkbench();
  const [list, setList] = useState<LibSummary[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const sessionId = wb?.sessionId ?? "";
  // Fetched again when this session's own artifacts change.
  const ownCount = useMemo(() => [...(wb?.artifacts.values() ?? [])].reduce((n, v) => n + v.length, 0), [wb?.artifacts]);
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    workbenchApi
      .library(sessionId)
      .then((r) => !cancelled && (setList(r.artifacts), setError("")))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [sessionId, ownCount]);

  if (!wb) return null;
  const pins = wb.pins;
  const replies = pins.filter((p): p is Extract<PinT, { kind: "message" }> => p.kind === "message" && p.sessionId === sessionId);
  const kept = pins.filter((p): p is Exclude<PinT, { kind: "message" }> => p.kind !== "message");
  const needle = q.trim().toLowerCase();
  const shown = (list ?? []).filter((a) => !needle || a.title.toLowerCase().includes(needle) || folderName(a.cwd).toLowerCase().includes(needle));
  const refOf = (s: string, id: string) => (s === sessionId ? id : `${s}/${id}`);

  return (
    <div className="lib">
      <label className="lib-search">
        <Search size={13} strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">Search the library</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search artifacts" spellCheck={false} />
      </label>

      {replies.length > 0 && !needle && (
        <section className="lib-sec" aria-label="Pinned in this conversation">
          <h3 className="lib-h">Pinned in this conversation</h3>
          {replies.map((p) => (
            <div key={p.key} className="lib-row">
              <button className="lib-main" onClick={() => wb.jumpTo(p.uuid)} title="Show in the conversation">
                <span className="lib-ic">
                  {p.role === "user" ? <User size={14} strokeWidth={1.75} aria-hidden="true" /> : <MessageSquare size={14} strokeWidth={1.75} aria-hidden="true" />}
                </span>
                <span className="lib-t">
                  <span className="lib-quote">{p.text || "(no text)"}</span>
                  <small>{p.role === "user" ? "Your message" : `${agent}'s reply`}</small>
                </span>
              </button>
              <Unpin pin={p} />
            </div>
          ))}
        </section>
      )}

      {kept.length > 0 && !needle && (
        <section className="lib-sec" aria-label="Pinned">
          <h3 className="lib-h">Pinned to every session</h3>
          {kept.map((p) => {
            const tab = p.kind === "file" ? FILE_TAB + p.path : ARTIFACT_TAB + refOf(p.sessionId, p.id);
            const summary = p.kind === "artifact" ? list?.find((a) => a.sessionId === p.sessionId && a.id === p.id) : undefined;
            const Icon = p.kind === "file" ? File : summary ? TYPE_ICON[summary.type] : FileCode;
            return (
              <div key={p.key} className="lib-row">
                <button className="lib-main" onClick={() => wb.openPanel(tab)}>
                  <span className="lib-ic">
                    <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <span className="lib-t">
                    <b>{summary?.title ?? p.title}</b>
                    <small title={p.kind === "file" ? p.path : undefined} className={p.kind === "file" ? "lib-path" : undefined}>
                      {p.kind === "file" ? `\u200e${p.path}\u200e` : describe(summary, sessionId)}
                    </small>
                  </span>
                </button>
                <Unpin pin={p} />
              </div>
            );
          })}
        </section>
      )}

      <section className="lib-sec" aria-label="Kept artifacts">
        <h3 className="lib-h">
          Kept artifacts
          {list && <span className="lib-n">{shown.length}</span>}
        </h3>
        {error && !list ? (
          <p className="panel-empty">Couldn't read the library: {error}</p>
        ) : !list ? (
          <ListSkeleton label="Reading the library" rows={4} />
        ) : !shown.length ? (
          needle ? (
            <Empty compact Icon={Search} title="Nothing matches">
              No kept artifact has “{needle}” in its title.
            </Empty>
          ) : (
            <Empty compact Icon={Library} title="Nothing kept yet">
              When {agent} keeps an artifact, or you keep one it showed, it lands here for every session.
            </Empty>
          )
        ) : (
          shown.map((a) => {
            const Icon = a.url ? Globe : TYPE_ICON[a.type];
            const pin = { kind: "artifact", sessionId: a.sessionId, id: a.id, title: a.title } as const;
            const on = wb.isPinned(pinKey(pin));
            return (
              <div key={`${a.sessionId}/${a.id}`} className="lib-row">
                <button className="lib-main" onClick={() => wb.openArtifact(refOf(a.sessionId, a.id))}>
                  <span className="lib-ic">
                    <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <span className="lib-t">
                    <b>{a.title}</b>
                    <small>{describe(a, sessionId)}</small>
                  </span>
                </button>
                <button
                  className={`btn icon xs muted lib-pin ${on ? "on" : ""}`}
                  aria-pressed={on}
                  aria-label={on ? `Unpin ${a.title}` : `Pin ${a.title} to every session`}
                  title={on ? "Unpin" : "Pin to every session"}
                  onClick={() => wb.togglePin(pin)}
                >
                  <Pin size={13} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}

function Unpin({ pin }: { pin: PinT }) {
  const wb = useWorkbench();
  return (
    <button className="btn icon xs muted lib-pin on" aria-label="Unpin" title="Unpin" onClick={() => wb?.togglePin(pin)}>
      <PinOff size={13} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

function describe(a: LibSummary | undefined, sessionId: string) {
  if (!a) return "Kept artifact";
  const where = a.sessionId === sessionId ? "This conversation" : folderName(a.cwd);
  const who = a.lastBy === "you" ? " · edited by you" : "";
  return `${a.url ? "claude.ai · " : ""}${where} · v${a.versions}${who} · ${ago(a.updatedAt)}`;
}

function ago(ms: number) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d < 7) return d === 1 ? "yesterday" : `${d} days ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
