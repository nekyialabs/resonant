import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Globe, RefreshCw } from "lucide-react";
import type { Item } from "../transcript";
import { Empty } from "./ui/Empty";

// The Preview tab: a small browser for the dev server a session started. The page loads
// in your own browser, so "localhost" means the device you're reading this on.

const LOCAL_URL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{2,5})?(?:\/[^\s"'`<>)\]]*)?/gi;

/** Local addresses the session's commands printed, newest first. */
export function localUrls(items: Item[]): string[] {
  const found: string[] = [];
  const walk = (list: Item[]) => {
    for (const i of list) {
      if (i.kind !== "tool") continue;
      if (i.result?.text && (i.name === "Bash" || i.name === "PowerShell" || i.name === "BashOutput" || i.name === "Monitor")) {
        for (const m of i.result.text.matchAll(LOCAL_URL)) found.push(m[0].replace("0.0.0.0", "localhost").replace(/[.,;:]+$/, ""));
      }
      walk(i.children);
    }
  };
  walk(items);
  return [...new Set(found.reverse())].slice(0, 6);
}

export function PreviewPanel({ items, version }: { items: Item[]; version: number }) {
  const urls = useMemo(() => localUrls(items), [items, version]);
  const [url, setUrl] = useState("");
  const [draft, setDraft] = useState("");
  const [nonce, setNonce] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!url && urls[0]) {
      setUrl(urls[0]);
      setDraft(urls[0]);
    }
  }, [url, urls]);
  const go = (u: string) => {
    let next = u.trim();
    if (!next) return;
    if (!/^https?:\/\//i.test(next)) next = `http://${next}`;
    setUrl(next);
    setDraft(next);
    setNonce((n) => n + 1);
  };
  const sameOrigin = useMemo(() => {
    try {
      return Boolean(url) && new URL(url).origin === location.origin;
    } catch {
      return false;
    }
  }, [url]);
  const blocked = location.protocol === "https:" && /^http:/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(url);
  return (
    <div className="preview">
      <form
        className="preview-bar"
        onSubmit={(e) => {
          e.preventDefault();
          go(draft);
        }}
      >
        <Globe size={14} strokeWidth={1.75} aria-hidden="true" className="preview-globe" />
        <label className="preview-url">
          <span className="sr-only">Address</span>
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="localhost:5173" spellCheck={false} autoCapitalize="off" />
        </label>
        <button type="button" className="btn icon xs muted" aria-label="Reload" title="Reload" disabled={!url} onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <a className={`btn icon xs muted ${url ? "" : "disabled"}`} aria-label="Open in a new tab" title="Open in a new tab" href={url || undefined} target="_blank" rel="noreferrer noopener">
          <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
        </a>
      </form>
      {urls.length > 0 && (
        <div className="preview-found" aria-label="Addresses this session printed">
          {urls.map((u) => (
            <button key={u} className="chip" aria-pressed={u === url} onClick={() => go(u)}>
              {u.replace(/^https?:\/\//, "")}
            </button>
          ))}
        </div>
      )}
      <div className="preview-body">
        {!url ? (
          <Empty compact Icon={Globe} title="Nothing to preview yet">
            Start a dev server in this session, or type an address above. The page loads in your browser, so localhost means this device.
          </Empty>
        ) : sameOrigin ? (
          <p className="panel-empty">That's Clod itself. Open it in a new tab instead.</p>
        ) : blocked ? (
          <p className="panel-empty">Your browser won't show an http page inside Clod over https. Open it in a new tab instead.</p>
        ) : (
          <iframe
            key={`${url}#${nonce}`}
            ref={frame}
            className="preview-frame"
            title="Preview"
            src={url}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
          />
        )}
      </div>
    </div>
  );
}
