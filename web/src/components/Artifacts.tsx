import { useEffect, useMemo, useRef, useState } from "react";
import { BookmarkPlus, CircleAlert, Code, Copy, ExternalLink, FileCode, FileText, Globe, History, Image, Layers, Maximize2, PanelRightOpen, Pencil, Pin, PinOff, X } from "lucide-react";
import { artifactOf, claudePageOf, type ArtifactVersion, type ToolItem } from "../transcript";
import { useWorkbench } from "../workbench";
import { pinKey } from "../workbenchApi";
import { Markdown } from "./Markdown";
import { PatchView, patchRows } from "./PatchView";
import { thumbRef } from "./ui/thumb";
import { Select } from "./ui/Select";
import { useAgentName } from "../agent";

// Artifacts in two kinds. "Show" draws inline in the conversation, T3 Code's way;
// "Keep" is a card in the conversation that opens as a side panel tab with versions,
// Resonant's way. HTML and SVG run in a sandboxed frame with no access to this page.

const TYPE_ICON = { html: FileCode, svg: Image, markdown: FileText, code: Code } as const;
const TYPE_PILL = { html: "html", svg: "svg", markdown: "md", code: "code" } as const;

/** An artifact call in the conversation: the render itself, or a card for a kept one. */
export function ArtifactBlock({ tool }: { tool: ToolItem }) {
  const a = useMemo(() => artifactOf(tool), [tool]);
  if (!a) return null;
  if (tool.result?.isError) {
    return (
      <div className="mini-card fail">
        <CircleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="n">{a.title}</span>
        <span className="mini-why">{tool.result.text.slice(0, 200)}</span>
      </div>
    );
  }
  return a.mode === "keep" ? <ArtifactCard artifact={a} /> : <ShowArtifact artifact={a} />;
}

function ShowArtifact({ artifact }: { artifact: Omit<ArtifactVersion, "version"> }) {
  const [full, setFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [why, setWhy] = useState(false);
  const framed = artifact.type === "html" || artifact.type === "svg";
  return (
    <figure className="art-frame" aria-label={artifact.title}>
      <div className="art-canvas">
        {framed ? (
          <ArtifactFrame artifact={artifact} onError={setError} />
        ) : artifact.type === "markdown" ? (
          <div className="art-md">
            <Markdown text={artifact.content} />
          </div>
        ) : (
          <CodeBlock text={artifact.content} />
        )}
      </div>
      <div className="art-hover">
        <KeepButton toolId={artifact.toolId} />
        <CopyIcon text={artifact.content} label="Copy source" />
        {framed && (
          <button className="btn glass icon xs" aria-label="Open full screen" title="Open full screen" onClick={() => setFull(true)}>
            <Maximize2 size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>
      {error && (
        <div className="mini-card fail">
          <CircleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="n">{artifact.title} reported an error</span>
          <button className="inline-btn" aria-expanded={why} onClick={() => setWhy(!why)}>
            Details
          </button>
          {why && <code className="mini-why">{error}</code>}
        </div>
      )}
      {full && <FullScreen artifact={artifact} onClose={() => setFull(false)} />}
    </figure>
  );
}

/** Keeps something Claude only showed, so it opens beside the chat with versions. */
function KeepButton({ toolId }: { toolId: string }) {
  const wb = useWorkbench();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!wb) return null;
  const kept = wb.keptFrom(toolId);
  const label = error || (kept ? "Kept. Open beside the chat" : "Keep: open beside the chat, with versions");
  return (
    <button
      className={`btn glass xs art-keep ${error ? "err" : ""}`}
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={() => {
        if (kept) return wb.openArtifact(kept);
        setBusy(true);
        setError("");
        wb.keepShown(toolId)
          .catch((err) => setError(err.message))
          .finally(() => setBusy(false));
      }}
    >
      {kept ? <PanelRightOpen size={13} strokeWidth={1.75} aria-hidden="true" /> : <BookmarkPlus size={13} strokeWidth={1.75} aria-hidden="true" />}
      {kept ? "Kept" : "Keep"}
    </button>
  );
}

function ArtifactCard({ artifact }: { artifact: Omit<ArtifactVersion, "version"> }) {
  const wb = useWorkbench();
  const versions = wb?.artifacts.get(artifact.id) ?? [];
  const mine = versions.find((v) => v.toolId === artifact.toolId)?.version ?? versions.length;
  const latest = versions.length;
  const Icon = TYPE_ICON[artifact.type];
  return (
    <button className="art-card" onClick={() => wb?.openArtifact(artifact.id, mine < latest ? mine : undefined)}>
      <span className="thumb">
        <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
      </span>
      <span className="t">
        <b>{artifact.title}</b>
        <small>{mine < latest ? `v${mine} · updated since` : latest > 1 ? `v${mine}` : "Open beside the chat"}</small>
      </span>
      <span className="type-pill">{TYPE_PILL[artifact.type]}</span>
      <PanelRightOpen className="open" size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/**
 * A page Claude published to claude.ai or read from there (Claude Code's own Artifact tool). claude.ai
 * won't load inside another site, so the card opens Resonant's copy beside the chat, and links to the live page.
 */
export function ClaudePageBlock({ tool }: { tool: ToolItem }) {
  const wb = useWorkbench();
  const page = useMemo(() => claudePageOf(tool), [tool]);
  if (!page) return null;
  const versions = wb?.artifacts.get(page.libraryId) ?? [];
  const mine = versions.find((v) => v.toolId === tool.id);
  const title = mine?.title ?? versions[versions.length - 1]?.title ?? (page.file ? page.file.split(/[\\/]/).pop() : null) ?? "claude.ai artifact";
  const verb = page.action === "publish" ? "Published to claude.ai" : "Opened from claude.ai";
  const ver = mine && versions.length > 1 ? ` · v${mine.version}` : "";
  return (
    <div className="art-card cl-card">
      <button className="cl-open" onClick={() => wb?.openArtifact(page.libraryId, mine && mine.version < versions.length ? mine.version : undefined)} aria-label={`${title}: open beside the chat`}>
        <span className="thumb">
          <Globe size={18} strokeWidth={1.75} aria-hidden="true" />
        </span>
        <span className="t">
          <b>{title}</b>
          <small>
            {verb}
            {ver}
          </small>
        </span>
        <PanelRightOpen className="open" size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <a className="btn icon sm muted cl-live" href={page.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${title} on claude.ai`} title="Open on claude.ai">
        <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
      </a>
    </div>
  );
}

/** A kept artifact as a side panel tab: this session's (ref = id) or another's (ref = session/id). */
export function ArtifactPanel({ refId }: { refId: string }) {
  const wb = useWorkbench();
  const agent = useAgentName();
  const versions = wb?.versionsOf(refId) ?? [];
  const latest = versions.length;
  const shown = Math.min(wb?.pinned[refId] ?? latest, latest);
  const a = versions[shown - 1];
  const [mode, setMode] = useState<"read" | "source">("read");
  const [compare, setCompare] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    setCompare(false);
    setError(null);
  }, [refId, shown]);
  if (!wb) return null;
  if (!a) return <p className="panel-empty">{wb.versionsOf(refId) ? "This artifact isn't in the library any more." : "Opening…"}</p>;
  const { sessionId: owner, id } = wb.refParts(refId);
  const elsewhere = owner !== wb.sessionId;
  const prev = versions[shown - 2];
  const readable = a.type !== "code";
  const changed = prev ? describeChange(prev.content, a.content) : null;
  const pin = { kind: "artifact", sessionId: owner, id, title: versions[latest - 1].title } as const;
  const isPinned = wb.isPinned(pinKey(pin));
  const editing = draft !== null;
  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    setSaveError("");
    try {
      const n = await wb.saveVersion(refId, draft);
      setDraft(null);
      if (!elsewhere) wb.notice(`Saved your edit of "${a.title}" as v${n}. ${agent} gets it with your next message.`);
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="ap">
      <div className="ap-head">
        <Layers size={14} strokeWidth={1.75} aria-hidden="true" className="ap-icon" />
        <span className="ttl" title={a.title}>
          {a.title}
        </span>
        <span className="type-pill">{TYPE_PILL[a.type]}</span>
        <span className="push">
          {latest > 1 ? (
            <Select
              variant="bare"
              className="ver-select align-end"
              label="Version"
              value={String(shown)}
              disabled={editing}
              onChange={(v) => wb.pinVersion(refId, Number(v) === latest ? null : Number(v))}
              options={versions.map((v) => ({ value: String(v.version), label: `v${v.version} of ${latest}`, sub: v.version === latest ? "latest" : undefined }))}
            />
          ) : (
            <span className="ver static">v1</span>
          )}
          {readable && !editing && (
            <span className="seg" role="group" aria-label="View" ref={thumbRef}>
              <button aria-pressed={mode === "read"} onClick={() => setMode("read")}>
                Read
              </button>
              <button aria-pressed={mode === "source"} onClick={() => setMode("source")}>
                Source
              </button>
            </span>
          )}
          {!editing && (
            <button
              className="btn icon xs muted"
              aria-label={shown < latest ? `Edit, starting from v${shown}` : "Edit"}
              title={shown < latest ? `Edit, starting from v${shown}` : "Edit"}
              onClick={() => {
                setDraft(a.content);
                setSaveError("");
              }}
            >
              <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          <button
            className={`btn icon xs muted ${isPinned ? "pin-on" : ""}`}
            aria-pressed={isPinned}
            aria-label={isPinned ? "Unpin" : "Pin to every session's panel"}
            title={isPinned ? "Unpin" : "Pin to every session's panel"}
            onClick={() => wb.togglePin(pin)}
          >
            {isPinned ? <PinOff size={13} strokeWidth={1.75} aria-hidden="true" /> : <Pin size={13} strokeWidth={1.75} aria-hidden="true" />}
          </button>
          <CopyIcon text={a.content} label="Copy" plain />
          {a.url && (
            <a className="btn icon xs muted" href={a.url} target="_blank" rel="noopener noreferrer" aria-label="Open the live page on claude.ai" title="Open the live page on claude.ai">
              <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
            </a>
          )}
        </span>
      </div>
      {elsewhere && !editing && <p className="wb-note ap-from">From another conversation. Edits go to that conversation's {agent}.</p>}
      <div className="ap-body">
        {editing ? (
          <label className="ap-edit">
            <span className="sr-only">Edit {a.title}</span>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={a.type === "markdown"}
              autoFocus
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void save();
                } else if (e.key === "Escape") setDraft(null);
              }}
            />
          </label>
        ) : compare && prev ? (
          <PatchView before={prev.content} after={a.content} label={`Changes from v${prev.version}`} />
        ) : mode === "source" || !readable ? (
          <CodeBlock text={a.content} numbered />
        ) : a.type === "markdown" ? (
          <div className="ap-prose">
            <Markdown text={a.content} />
          </div>
        ) : (
          <div className="ap-render">
            <ArtifactFrame key={a.toolId} artifact={a} onError={setError} />
          </div>
        )}
        {error && mode === "read" && !compare && !editing && (
          <div className="mini-card fail ap-error">
            <CircleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
            <span className="n">The page reported an error</span>
            <code className="mini-why">{error}</code>
          </div>
        )}
      </div>
      {editing ? (
        <div className="ap-foot editing">
          <Pencil size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>{saveError || `Saves as v${latest + 1}${elsewhere ? "" : `. ${agent} gets it with your next message`}`}</span>
          <span className="push acts">
            <button className="btn xs" onClick={() => setDraft(null)} disabled={saving}>
              Cancel
            </button>
            <button className="btn xs primary" onClick={() => void save()} disabled={saving || draft === a.content || !draft.trim()}>
              Save v{latest + 1}
            </button>
          </span>
        </div>
      ) : (
        <div className="ap-foot">
          <History size={12} strokeWidth={1.75} aria-hidden="true" />
          <span>{footLine(a, prev, changed, shown, agent)}</span>
          {prev && (
            <button className="inline-btn muted push" aria-pressed={compare} onClick={() => setCompare(!compare)}>
              {compare ? "Back to the artifact" : `Compare with v${prev.version}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function footLine(a: ArtifactVersion, prev: ArtifactVersion | undefined, changed: string | null, shown: number, agent: string) {
  if (a.from === "show") return prev ? `You kept what ${agent} showed as v${shown}` : "Kept from the conversation";
  if (a.from === "file") return prev ? `You kept the file again as v${shown}` : `Kept from a file ${agent} wrote`;
  if (a.from === "reply") return "Kept from a reply";
  if (a.from === "claude.ai") return `A copy of the page on claude.ai${prev ? `, v${shown}` : ""}. Saving data and asking Claude work only there`;
  if (!prev) return a.by === "you" ? "First version, yours" : "First version";
  return `${a.by === "you" ? "You" : agent} ${changed} in v${shown}`;
}

function describeChange(before: string, after: string) {
  const { added, removed } = patchRows(before, after, 0);
  const n = Math.max(added, removed);
  return n === 0 ? "changed nothing" : `changed ${n} ${n === 1 ? "line" : "lines"}`;
}

function FullScreen({ artifact, onClose }: { artifact: Omit<ArtifactVersion, "version">; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="art-full" aria-label={artifact.title} onClose={onClose} onCancel={onClose}>
      <div className="art-full-head">
        <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="ttl">{artifact.title}</span>
        <button className="btn icon sm muted" aria-label="Close" title="Close" onClick={onClose} autoFocus>
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="art-full-body">
        <ArtifactFrame artifact={artifact} fill />
      </div>
    </dialog>
  );
}

function CodeBlock({ text, numbered }: { text: string; numbered?: boolean }) {
  if (!numbered) return <pre className="art-code">{text}</pre>;
  const lines = text.replace(/\n$/, "").split("\n");
  return (
    <pre className="art-code numbered">
      {lines.map((l, i) => (
        <span key={i} className="code-line">
          <span className="code-no" aria-hidden="true">
            {i + 1}
          </span>
          {l || " "}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

function CopyIcon({ text, label, plain }: { text: string; label: string; plain?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={`btn icon xs ${plain ? "muted" : "glass"}`}
      aria-label={done ? "Copied" : label}
      title={done ? "Copied" : label}
      onClick={() =>
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {})
      }
    >
      <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

// ---- The sandboxed frame ----

const THEME_VARS = ["--bg", "--bg-2", "--bg-3", "--surface", "--text", "--text-2", "--text-3", "--line", "--line-2", "--amber", "--amber-bright", "--lavender", "--add", "--del"];
const RENAMED: [string, string][] = [
  ["--font-serif", "--serif"],
  ["--font-sans", "--sans"],
  ["--font-mono", "--mono"],
];

/** Resonant's colours and fonts as CSS for the frame's :root. */
function themeCss(): { css: string; mode: string } {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  const vars: string[] = [];
  for (const v of THEME_VARS) vars.push(`${v}:${cs.getPropertyValue(v).trim()}`);
  for (const [to, from] of RENAMED) vars.push(`${to}:${cs.getPropertyValue(from).trim()}`);
  for (let i = 1; i <= 6; i++) vars.push(`--chart-${i}:${cs.getPropertyValue(`--chart-${i}`).trim()}`);
  vars.push("--radius:10px");
  const mode = root.dataset.theme === "light" ? "light" : "dark";
  return { css: `:root{${vars.join(";")};color-scheme:${mode}}`, mode };
}

// Network stays shut except https libraries, styles, images and fonts, plus Resonant's own
// font files; the frame has no same-origin access, so it can't read this page, its cookie
// or its storage either way.
const csp = () =>
  `default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https: ${location.origin}; media-src data: blob: https:`;

const RESONANT_FONTS = /^["']?(Lora|Inter Variable|JetBrains Mono Variable)["']?$/i;
let fontCss: string | null = null;

/**
 * Resonant's own @font-face rules (Lora, Inter, JetBrains Mono), with absolute addresses, so
 * the sandboxed frame can use the same fonts. The server lets any origin load them.
 */
export function clodFontFaces(): string {
  if (fontCss) return fontCss;
  const out: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // another origin's sheet
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      if (!RESONANT_FONTS.test(rule.style.getPropertyValue("font-family").trim())) continue;
      const base = sheet.href ?? location.href;
      out.push(rule.cssText.replace(/url\((['"]?)([^)'"]+)\1\)/g, (_m, _q, u: string) => `url("${new URL(u, base).href}")`));
    }
  }
  // Fonts come in with the page's CSS; only cache once they're there.
  if (out.length) fontCss = out.join("\n");
  return out.join("\n");
}

const BRIDGE = `(function(){
var post=function(m){m.clodArtifact=1;parent.postMessage(m,"*")};var last=-1;
function measure(){var b=document.body;if(!b)return;var h=Math.ceil(Math.max(b.scrollHeight,b.getBoundingClientRect().height));if(h!==last){last=h;post({type:"height",height:h})}}
addEventListener("load",measure);if(window.ResizeObserver)addEventListener("DOMContentLoaded",function(){new ResizeObserver(measure).observe(document.body)});
addEventListener("error",function(e){post({type:"error",message:String(e.message||"Error")+(e.lineno?" (line "+e.lineno+")":"")})});
addEventListener("unhandledrejection",function(e){var r=e.reason;post({type:"error",message:"Unhandled: "+String(r&&r.message||r)})});
addEventListener("message",function(e){if(e.source!==parent)return;var d=e.data;if(d&&d.clodTheme){var s=document.getElementById("clod-theme");if(s)s.textContent=d.css;document.documentElement.setAttribute("data-theme",d.mode);measure()}});
})();`;

function buildDoc(type: ArtifactVersion["type"], content: string, theme: { css: string; mode: string }) {
  const head =
    `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp()}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<style>${clodFontFaces()}</style>` +
    `<style id="clod-theme">${theme.css}</style>` +
    `<style>html,body{margin:0;background:transparent;color:var(--text);font:15px/1.6 var(--font-sans)}*{box-sizing:border-box}svg{max-width:100%;height:auto}</style>` +
    `<script>${BRIDGE}</script>` +
    // Full pages (such as ones from claude.ai) often theme themselves from data-theme: follow Resonant's
    // mode, unless the page set its own.
    `<script>(function(d){if(!d.hasAttribute("data-theme"))d.setAttribute("data-theme","${theme.mode === "light" ? "light" : "dark"}")})(document.documentElement)</script>`;
  if (type === "svg") return `<!doctype html><html data-theme="${theme.mode}"><head>${head}</head><body>${content}</body></html>`;
  // <head>, not <header>.
  if (/<head(?:\s[^>]*)?>/i.test(content)) return content.replace(/<head(?:\s[^>]*)?>/i, (m) => m + head);
  if (/<html[^>]*>/i.test(content)) return content.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return `<!doctype html><html data-theme="${theme.mode}"><head>${head}</head><body>${content}</body></html>`;
}

/** Follows the page's light/dark switch. */
function useThemeMode() {
  const [mode, setMode] = useState(() => document.documentElement.dataset.theme ?? "dark");
  useEffect(() => {
    const obs = new MutationObserver(() => setMode(document.documentElement.dataset.theme ?? "dark"));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return mode;
}

const MIN_H = 60;
const MAX_H = 2000;
/** Heights pages last reported, so a remounted frame opens at its size instead of jumping. */
const heights = new Map<string, number>();

export function ArtifactFrame({
  artifact,
  onError,
  fill,
  title,
}: {
  artifact: Pick<ArtifactVersion, "type" | "content" | "title" | "toolId">;
  onError?: (message: string) => void;
  /** Fill the parent's height instead of fitting the page. */
  fill?: boolean;
  title?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(() => heights.get(artifact.toolId) ?? 160);
  const mode = useThemeMode();
  // Built once per content: a theme change is posted in, so the page keeps its state.
  const doc = useMemo(() => buildDoc(artifact.type, artifact.content, themeCss()), [artifact.type, artifact.content]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = themeCss();
    frame.current?.contentWindow?.postMessage({ clodTheme: 1, css: t.css, mode: t.mode }, "*");
  }, [mode]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as { clodArtifact?: number; type?: string; height?: number; message?: string };
      if (!d?.clodArtifact) return;
      if (d.type === "height" && typeof d.height === "number" && Number.isFinite(d.height)) {
        const h = Math.min(MAX_H, Math.max(MIN_H, Math.ceil(d.height)));
        heights.set(artifact.toolId, h);
        setHeight(h);
      } else if (d.type === "error" && typeof d.message === "string") onError?.(d.message.slice(0, 500));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [artifact.toolId, onError]);
  return (
    <iframe
      ref={frame}
      className="art-iframe"
      title={title ?? artifact.title}
      sandbox="allow-scripts"
      srcDoc={doc}
      style={fill ? { height: "100%" } : { height }}
    />
  );
}
