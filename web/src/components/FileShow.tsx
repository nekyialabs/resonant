import { useEffect, useState } from "react";
import { AppWindow, BookmarkPlus } from "lucide-react";
import { useWorkbench } from "../workbench";
import { workbenchApi } from "../workbenchApi";
import { ArtifactFrame } from "./Artifacts";
import { Markdown } from "./Markdown";
import { requestPreview } from "./PreviewPanel";

// Pages, drawings and documents Claude writes as files (.html, .svg, .md) can be looked at
// like artifacts: rendered in place, opened in the Preview tab with their own CSS and
// scripts, or kept in the library as an artifact with versions.

export type FileKind = "html" | "svg" | "markdown";

export function fileKind(path: string): FileKind | null {
  const ext = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "svg") return "svg";
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
  return null;
}

export const KIND_LABEL: Record<FileKind, string> = { html: "Page", svg: "Drawing", markdown: "Document" };

/** The file relative to the session's folder, or null when it's outside it. */
export function relToCwd(file: string, cwd: string | null): string | null {
  if (!cwd) return null;
  const root = cwd.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  const f = file.replace(/\\/g, "/");
  return f.toLowerCase().startsWith(root.toLowerCase()) ? f.slice(root.length) : null;
}

/** True when a page links files next to it (src="app.js", href="style.css"), which the sandbox can't load. */
export function usesOwnFiles(html: string): boolean {
  for (const m of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#]+)["']/gi)) {
    const u = m[1].trim();
    if (u && !/^(https?:|data:|blob:|mailto:|tel:|javascript:|\/\/)/i.test(u)) return true;
  }
  return false;
}

/** The file drawn as it would show: Markdown in Clod's type, HTML and SVG in the artifact sandbox. */
export function RenderedFile({ path, kind, content, version }: { path: string; kind: FileKind; content: string; version?: string | number }) {
  if (kind === "markdown") {
    return (
      <div className="ap-prose">
        <Markdown text={content} />
      </div>
    );
  }
  return <ArtifactFrame artifact={{ type: kind, content, title: path, toolId: `file:${path}:${version ?? content.length}` }} />;
}

/** Buttons for a file: Preview (pages) and Keep as an artifact. */
export function FileActions({ path, kind, compact }: { path: string; kind: FileKind; compact?: boolean }) {
  const wb = useWorkbench();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!wb) return null;
  const rel = relToCwd(path, wb.cwd);
  return (
    <>
      {kind === "html" && rel && (
        <button
          className={`btn xs ${compact ? "muted" : ""}`}
          title="Open in the Preview tab, with its own CSS, scripts and images"
          onClick={() => {
            requestPreview(wb.sessionId, "file", rel);
            wb.openPanel("preview");
          }}
        >
          <AppWindow size={13} strokeWidth={1.75} aria-hidden="true" />
          Preview
        </button>
      )}
      <button
        className={`btn xs ${compact ? "muted" : ""} ${error ? "err" : ""}`}
        title={error || "Keep a copy as an artifact: it opens beside the chat, with versions"}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError("");
          wb.keepFile(path)
            .catch((err) => setError(err.message))
            .finally(() => setBusy(false));
        }}
      >
        <BookmarkPlus size={13} strokeWidth={1.75} aria-hidden="true" />
        {error ? "Couldn't keep" : "Keep"}
      </button>
    </>
  );
}

/**
 * The body of a Write or Edit row for such a file: the changes, or the file as it renders.
 * Write rows render what was written; Edit rows read the file as it is now.
 */
export function FileShowToggle({ path, written, changes }: { path: string; written?: string; changes: React.ReactNode }) {
  const wb = useWorkbench();
  const kind = fileKind(path)!;
  const [view, setView] = useState<"changes" | "rendered">("changes");
  const [text, setText] = useState<string | null>(written ?? null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (view !== "rendered" || written !== undefined || !wb) return;
    let off = false;
    workbenchApi
      .file(wb.sessionId, path)
      .then((f) => !off && (f.kind === "text" ? setText(f.text ?? "") : setError("This file can't be shown here.")))
      .catch((err) => !off && setError(err.message));
    return () => {
      off = true;
    };
  }, [view, written, wb, path]);
  return (
    <>
      <div className="w-file-bar">
        <span className="seg" role="group" aria-label="View">
          <button aria-pressed={view === "changes"} onClick={() => setView("changes")}>
            Changes
          </button>
          <button aria-pressed={view === "rendered"} onClick={() => setView("rendered")}>
            {KIND_LABEL[kind]}
          </button>
        </span>
        <span className="push">
          <FileActions path={path} kind={kind} compact />
        </span>
      </div>
      {view === "changes" ? (
        changes
      ) : error ? (
        <p className="wb-note">{error}</p>
      ) : text === null ? (
        <p className="wb-note">Reading the file…</p>
      ) : (
        <div className="w-file-render">
          {kind === "html" && usesOwnFiles(text) && <p className="wb-note">Shown without its own CSS, scripts and images. Preview shows it whole.</p>}
          <RenderedFile path={path} kind={kind} content={text} />
        </div>
      )}
    </>
  );
}
