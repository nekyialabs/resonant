import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, ExternalLink, FileCode, Globe, Highlighter, LoaderCircle, MessageSquarePlus, RefreshCw, Smartphone, SquareMousePointer, X } from "lucide-react";
import { LOCAL, apiBase, sessionApiBase } from "../api";
import type { Item } from "../transcript";
import { useWorkbench } from "../workbench";
import { useAgentName } from "../agent";
import { Empty } from "./ui/Empty";
import { MarkUp } from "./MarkUp";
import { elementItem, errorsItem, markupItem, takeShot, type Picked, type PageView } from "./previewPoint";

// The Preview tab: a small browser for the dev server a session started, or for a page
// Claude wrote in the session's folder. Pages load through Clod's preview port
// (server/preview.ts), which runs on the computer the session runs on, so "localhost"
// means that computer, over https and from a phone too. Without the preview port (an
// older server, or a session on another machine) it falls back to loading the address
// straight in this browser.

const LOCAL_URL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{2,5})?(?:\/[^\s"'`<>)\]]*)?/gi;
const PAGE_FILE = /\.html?$/i;

/** Local addresses the session's commands printed, newest first. */
export function localUrls(items: Item[]): string[] {
  const found: string[] = [];
  const walk = (list: Item[]) => {
    for (const i of list) {
      if (i.kind !== "tool") continue;
      if (i.result?.text && (i.name === "Bash" || i.name === "PowerShell" || i.name === "BashOutput" || i.name === "Monitor")) {
        // Terminal colours would otherwise end up in the address.
        const text = i.result.text.replace(/\x1b\[[0-9;]*m/g, "");
        for (const m of text.matchAll(LOCAL_URL)) found.push(m[0].replace("0.0.0.0", "localhost").replace(/[.,;:]+$/, ""));
      }
      walk(i.children);
    }
  };
  walk(items);
  return [...new Set(found.reverse())].slice(0, 6);
}

/** HTML pages Claude wrote in the session's folder, newest first, relative to it. */
export function pageFiles(items: Item[], cwd: string | null): string[] {
  const found: string[] = [];
  const root = cwd ? cwd.replace(/\\/g, "/").replace(/\/+$/, "") + "/" : null;
  const walk = (list: Item[]) => {
    for (const i of list) {
      if (i.kind !== "tool") continue;
      if ((i.name === "Write" || i.name === "Edit" || i.name === "MultiEdit") && !i.result?.isError) {
        const p = String(i.input.file_path ?? "").replace(/\\/g, "/");
        if (PAGE_FILE.test(p) && root && p.toLowerCase().startsWith(root.toLowerCase())) found.push(p.slice(root.length));
      }
      walk(i.children);
    }
  };
  walk(items);
  return [...new Set(found.reverse())].slice(0, 6);
}

/** True for what the address bar should treat as a server address rather than a file. */
export function isAddress(text: string): boolean {
  const t = text.trim();
  return /^(https?:\/\/|localhost\b|127\.|\[::1\]|0\.0\.0\.0|:\d)/i.test(t) || /^[\w.-]+:\d{2,5}(\/|$)/.test(t);
}

// ---- Asking another part of the panel to open something here ----

type Request = { kind: "address" | "file"; value: string; at: number };
const pending = new Map<string, Request>();
const EVENT = "clod:preview";

/** Opens the Preview tab at an address or a file in the session's folder (the caller switches tabs). */
export function requestPreview(sessionId: string, kind: Request["kind"], value: string) {
  pending.set(sessionId, { kind, value, at: Date.now() });
  window.dispatchEvent(new CustomEvent(EVENT, { detail: sessionId }));
}

// ---- The preview port ----

interface PreviewConfig {
  enabled: boolean;
  listening: boolean;
  port: number;
  httpsPort: number;
  publicUrl: string | null;
}

let configPromise: Promise<PreviewConfig | null> | null = null;
const reachable = new Map<string, Promise<boolean>>();

function loadConfig(): Promise<PreviewConfig | null> {
  configPromise ??= fetch(`${apiBase(LOCAL)}/preview`)
    .then((r) => (r.ok ? (r.json() as Promise<PreviewConfig>) : null))
    .catch(() => null);
  return configPromise;
}

/** Where this browser reaches the preview port. */
export function previewOrigin(c: PreviewConfig, loc: Pick<Location, "protocol" | "hostname"> = location): string {
  if (c.publicUrl) return c.publicUrl.replace(/\/+$/, "");
  const host = loc.hostname.includes(":") && !loc.hostname.startsWith("[") ? `[${loc.hostname}]` : loc.hostname;
  return loc.protocol === "https:" ? `https://${host}:${c.httpsPort}` : `http://${host}:${c.port}`;
}

function ping(origin: string, again = false): Promise<boolean> {
  if (again) reachable.delete(origin);
  let p = reachable.get(origin);
  if (!p) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    p = fetch(`${origin}/__clod/ping`, { signal: ctl.signal, credentials: "omit" })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => clearTimeout(timer));
    reachable.set(origin, p);
  }
  return p;
}

async function openTicket(body: unknown): Promise<{ enter: string; url: string }> {
  const r = await fetch(`${apiBase(LOCAL)}/preview/open`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error || `Preview failed (${r.status})`);
  return j as { enter: string; url: string };
}

type Shown =
  | { via: "proxy"; kind: "address" | "file"; label: string; src: string }
  | { via: "direct"; kind: "address"; label: string; src: string }
  | { via: "none"; why: string };

const onThisDevice = () => ["localhost", "127.0.0.1", "[::1]", "::1"].includes(location.hostname);

export function PreviewPanel({ items, version, sessionId, cwd }: { items: Item[]; version: number; sessionId: string; cwd: string | null }) {
  const urls = useMemo(() => localUrls(items), [items, version]);
  const pages = useMemo(() => pageFiles(items, cwd), [items, version, cwd]);
  const local = sessionApiBase(sessionId) === apiBase(LOCAL);
  const [config, setConfig] = useState<PreviewConfig | null | undefined>(undefined);
  const [origin, setOrigin] = useState<string | null>(null);
  const [up, setUp] = useState<boolean | null>(null);
  // What's asked for: an address or a file path; then what the frame shows.
  const [want, setWant] = useState<{ kind: "address" | "file"; value: string; n: number } | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [draft, setDraft] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const [phone, setPhone] = useState(false);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  // The path the page is on now, from the page itself, so Reload keeps it.
  const at = useRef<string | null>(null);
  const wb = useWorkbench();
  const agent = useAgentName();
  // Pointing at the page: picking an element, a line about what's happening, and the mark-up.
  const [picking, setPicking] = useState(false);
  const [status, setStatus] = useState<{ text: string; busy?: boolean } | null>(null);
  const [markup, setMarkup] = useState<{ src: string; width: number; height: number; where: string } | null>(null);
  const views = useRef(new Map<number, (v: PageView | null) => void>());

  useEffect(() => {
    let off = false;
    void loadConfig().then(async (c) => {
      if (off) return;
      setConfig(c);
      if (c?.enabled && c.listening) {
        const o = previewOrigin(c);
        setOrigin(o);
        const ok = await ping(o);
        if (!off) setUp(ok);
      } else setUp(false);
    });
    return () => {
      off = true;
    };
  }, []);

  const go = useCallback((kind: "address" | "file", value: string) => {
    const v = value.trim();
    if (!v) return;
    at.current = null;
    setWant((w) => ({ kind, value: v, n: (w?.n ?? 0) + 1 }));
  }, []);

  // Something else in the panel asked for a page (a file's Preview button).
  useEffect(() => {
    const take = () => {
      const r = pending.get(sessionId);
      if (!r) return;
      pending.delete(sessionId);
      go(r.kind, r.value);
    };
    take();
    const on = (e: Event) => (e as CustomEvent<string>).detail === sessionId && take();
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [sessionId, go]);

  // Start on the newest address the session printed, or the newest page it wrote.
  useEffect(() => {
    if (want || pending.has(sessionId)) return;
    if (urls[0]) go("address", urls[0]);
    else if (pages[0] && local) go("file", pages[0]);
  }, [want, urls, pages, go, sessionId, local]);

  // Turn what's asked for into a frame.
  useEffect(() => {
    if (!want || up === null) return;
    let off = false;
    setErrors([]);
    setShowErrors(false);
    const proxied = local && up && origin;
    if (want.kind === "file") {
      setDraft(want.value);
      if (!proxied) {
        setShown({ via: "none", why: local ? "Pages from the session's folder need Clod's preview port." : "Pages from another machine's folder can't be shown here yet." });
        return;
      }
    } else setDraft(want.value.replace(/^http:\/\//, ""));
    if (!proxied) {
      let url = want.value;
      if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
      const blocked = location.protocol === "https:" && /^http:/i.test(url);
      setShown(
        blocked
          ? { via: "none", why: "Your browser won't show an http page inside Clod over https, and Clod's preview port isn't reachable from here." }
          : { via: "direct", kind: "address", label: url, src: url },
      );
      return;
    }
    setBusy(true);
    const body = want.kind === "file" ? { sessionId, file: want.value } : { address: want.value };
    openTicket(at.current && want.kind === "address" ? { address: joinPath(want.value, at.current) } : at.current ? { sessionId, file: filePath(at.current) } : body)
      .then((t) => !off && setShown({ via: "proxy", kind: want.kind, label: t.url, src: origin + t.enter }))
      .catch((err) => !off && setShown({ via: "none", why: err.message }))
      .finally(() => !off && setBusy(false));
    return () => {
      off = true;
    };
  }, [want, up, origin, local, sessionId]);

  // The page reports where it is and what went wrong (server/preview.ts adds the script).
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as { clodPreview?: number; type?: string; path?: string; message?: string };
      if (!d?.clodPreview) return;
      if (d.type === "nav" && typeof d.path === "string") {
        at.current = d.path;
        if (want?.kind === "address") setDraft(joinPath(want.value, d.path).replace(/^http:\/\//, ""));
        else setDraft(filePath(d.path));
      } else if (d.type === "error" && typeof d.message === "string") {
        const msg = d.message.slice(0, 500);
        setErrors((list) => (list.length >= 50 || list[list.length - 1] === msg ? list : [...list, msg]));
      } else if (d.type === "pickoff") {
        setPicking(false);
      } else if (d.type === "picked") {
        setPicking(false);
        void onPicked.current(e.data as Picked);
      } else if (d.type === "view") {
        const v = e.data as { id?: number; view?: PageView };
        views.current.get(Number(v.id))?.(v.view ?? null);
      }
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [want]);

  // The frame changed: whatever was being picked there is gone.
  useEffect(() => {
    setPicking(false);
    setMarkup(null);
  }, [shown]);

  // Esc here (outside the page) stops picking too.
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && togglePick(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);

  const post = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ clodPreview: 1, ...m }, "*");
  const togglePick = (on: boolean) => {
    setPicking(on);
    setStatus(null);
    post({ type: "pick", on });
  };

  /** Where the page is scrolled and how big it is, from the page itself. */
  const askView = (): Promise<PageView | null> =>
    new Promise((resolve) => {
      const id = Math.floor(Math.random() * 1e9);
      const timer = window.setTimeout(() => done(null), 1500);
      const done = (v: PageView | null) => {
        window.clearTimeout(timer);
        views.current.delete(id);
        resolve(v);
      };
      views.current.set(id, done);
      post({ type: "view", id });
    });

  /** The page as an address or a file, for a picture of it, and how to name it. */
  const page = (path?: string | null) => {
    const p = path ?? at.current;
    if (want?.kind === "file") {
      const file = p ? filePath(p) : want.value;
      return { body: { sessionId, file }, where: file };
    }
    const address = p && want ? joinPath(want.value, p) : (want?.value ?? "");
    return { body: { address }, where: address.replace(/^https?:\/\//, "") };
  };

  const flash = (text: string) => {
    setStatus({ text });
    window.setTimeout(() => setStatus((s) => (s?.text === text ? null : s)), 3500);
  };

  const picked = async (p: Picked) => {
    if (!wb) return;
    const target = page(p.path);
    setStatus({ text: "Taking a picture of it…", busy: true });
    const shot = await takeShot({ ...target.body, ...shotView(p.view), rect: p.rect, selector: p.selector, phone }).catch(() => null);
    wb.attach([elementItem(p, target.where, shot)]);
    flash(shot ? "Added to your message." : "Added to your message, without a picture.");
  };

  const onPicked = useRef(picked);
  onPicked.current = picked;

  const startMarkup = async () => {
    if (!wb) return;
    setStatus({ text: "Taking a picture of the page…", busy: true });
    const view = await askView();
    const target = page();
    try {
      const shot = await takeShot({ ...target.body, ...shotView(view, frame.current), phone });
      const src = `data:${shot.mediaType};base64,${shot.data}`;
      const img = new Image();
      img.src = src;
      await img.decode();
      setStatus(null);
      setMarkup({ src, width: img.naturalWidth, height: img.naturalHeight, where: target.where });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err) });
    }
  };

  const sendErrors = () => {
    if (!wb || !errors.length) return;
    wb.attach([errorsItem(errors, page().where)]);
    setShowErrors(false);
    flash("Errors added to your message.");
  };

  const pointable = Boolean(wb && shown?.via === "proxy");

  const reload = () => {
    if (origin && up === false) void ping(origin, true).then(setUp);
    if (want) setWant({ ...want, n: want.n + 1 });
  };

  const openNewTab = () => {
    if (!shown || shown.via === "none") return;
    if (shown.via === "direct") {
      window.open(shown.src, "_blank", "noopener");
      return;
    }
    // A fresh ticket: the one in the frame has been used.
    const w = window.open("about:blank", "_blank");
    const body = want?.kind === "file" ? { sessionId, file: at.current ? filePath(at.current) : want.value } : { address: at.current && want ? joinPath(want.value, at.current) : want?.value };
    openTicket(body)
      .then((t) => {
        if (w) {
          w.opener = null;
          w.location.href = origin + t.enter;
        }
      })
      .catch(() => w?.close());
  };

  const submit = (text: string) => {
    if (!text.trim()) return;
    go(isAddress(text) || !local ? "address" : "file", text);
  };

  const note =
    config === undefined || up === null
      ? null
      : !local
        ? "This session runs on another machine, so localhost here means the device you're reading this on."
        : config && config.enabled && config.listening && !up && !onThisDevice()
          ? setupNote(config)
          : null;

  return (
    <div className="preview">
      <form
        className="preview-bar"
        onSubmit={(e) => {
          e.preventDefault();
          submit(draft);
        }}
      >
        {want?.kind === "file" ? (
          <FileCode size={14} strokeWidth={1.75} aria-hidden="true" className="preview-globe" />
        ) : (
          <Globe size={14} strokeWidth={1.75} aria-hidden="true" className="preview-globe" />
        )}
        <label className="preview-url">
          <span className="sr-only">Address, or a file in this session's folder</span>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={local ? "localhost:5173 or index.html" : "localhost:5173"}
            spellCheck={false}
            autoCapitalize="off"
            enterKeyHint="go"
          />
        </label>
        {errors.length > 0 && (
          <button
            type="button"
            className="btn xs preview-errors"
            aria-expanded={showErrors}
            title="Errors the page reported"
            onClick={() => setShowErrors(!showErrors)}
          >
            <CircleAlert size={12} strokeWidth={1.75} aria-hidden="true" />
            {errors.length}
            <span className="sr-only">{errors.length === 1 ? " error" : " errors"}</span>
          </button>
        )}
        {pointable && (
          <>
            <button
              type="button"
              className="btn icon xs muted preview-pick"
              aria-pressed={picking}
              aria-label="Pick an element"
              title={`Pick an element to tell ${agent} about`}
              onClick={() => togglePick(!picking)}
            >
              <SquareMousePointer size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn icon xs muted"
              aria-label="Mark up the page"
              title={`Draw on a picture of the page for ${agent}`}
              disabled={Boolean(status?.busy) || Boolean(markup)}
              onClick={() => void startMarkup()}
            >
              <Highlighter size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </>
        )}
        <button
          type="button"
          className="btn icon xs muted preview-phone"
          aria-pressed={phone}
          aria-label="Phone width"
          title="Phone width"
          onClick={() => setPhone(!phone)}
        >
          <Smartphone size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="btn icon xs muted" aria-label="Reload" title="Reload" disabled={!want} onClick={reload}>
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="btn icon xs muted" aria-label="Open in a new tab" title="Open in a new tab" disabled={!shown || shown.via === "none"} onClick={openNewTab}>
          <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </form>
      {(urls.length > 0 || pages.length > 0) && (
        <div className="preview-found" aria-label="Addresses and pages from this session">
          {urls.map((u) => (
            <button key={u} className="chip" aria-pressed={want?.kind === "address" && want.value === u} onClick={() => go("address", u)}>
              <Globe size={11} strokeWidth={1.75} aria-hidden="true" />
              {u.replace(/^https?:\/\//, "")}
            </button>
          ))}
          {local &&
            pages.map((p) => (
              <button key={p} className="chip" aria-pressed={want?.kind === "file" && want.value === p} onClick={() => go("file", p)} title={p}>
                <FileCode size={11} strokeWidth={1.75} aria-hidden="true" />
                {p.split("/").pop()}
              </button>
            ))}
        </div>
      )}
      {note && <p className="wb-note preview-note">{note}</p>}
      {picking ? (
        <div className="preview-strip picking" role="status">
          <SquareMousePointer size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>Click something on the page to tell {agent} about it.</span>
          <button type="button" className="btn xs muted" onClick={() => togglePick(false)}>
            <X size={12} strokeWidth={1.75} aria-hidden="true" />
            Stop
          </button>
        </div>
      ) : (
        status && (
          <div className={`preview-strip ${status.busy ? "busy" : ""}`} role="status">
            {status.busy && <LoaderCircle className="spin" size={13} strokeWidth={1.75} aria-hidden="true" />}
            <span>{status.text}</span>
          </div>
        )
      )}
      {showErrors && errors.length > 0 && (
        <div className="preview-errlist" role="log" aria-label="Errors the page reported">
          {errors.map((e, i) => (
            <code key={i}>{e}</code>
          ))}
          <div className="preview-err-acts">
            {wb && (
              <button type="button" className="btn xs" onClick={sendErrors} title={`Put these errors in your message to ${agent}`}>
                <MessageSquarePlus size={12} strokeWidth={1.75} aria-hidden="true" />
                Add to message
              </button>
            )}
            <button className="inline-btn muted" onClick={() => (setErrors([]), setShowErrors(false))}>
              Clear
            </button>
          </div>
        </div>
      )}
      <div className={`preview-body ${phone ? "phone" : ""}`}>
        {!want ? (
          <Empty compact Icon={Globe} title="Nothing to preview yet">
            {local
              ? "Start a dev server in this session, or type an address or an .html file from the session's folder above. Pages load from the computer the session runs on."
              : "Start a dev server in this session, or type an address above."}
          </Empty>
        ) : !shown || (busy && shown.via !== "proxy") ? (
          <p className="panel-empty">Opening…</p>
        ) : shown.via === "none" ? (
          <p className="panel-empty">{shown.why}</p>
        ) : (
          <iframe
            key={shown.src}
            ref={frame}
            className="preview-frame"
            title={`Preview of ${shown.label}`}
            src={shown.src}
            // The preview port is its own origin, so the page keeps its storage without reaching Clod's.
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            allow="clipboard-write"
          />
        )}
        {markup && (
          <MarkUp
            {...markup}
            onCancel={() => setMarkup(null)}
            onDone={(jpeg) => {
              wb?.attach([markupItem(jpeg, markup.where)]);
              setMarkup(null);
              flash("Added to your message.");
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The frame's size and scroll, as the page reported them (or the frame's size when it didn't). */
function shotView(v: PageView | null, el?: HTMLIFrameElement | null) {
  return {
    width: v?.w ?? el?.clientWidth,
    height: v?.h ?? el?.clientHeight,
    scrollX: v?.sx ?? 0,
    scrollY: v?.sy ?? 0,
    dark: v?.dark,
  };
}

/** A path the page reported, as a file in the session's folder. */
function filePath(p: string): string {
  const bare = p.replace(/[?#].*$/, "").replace(/^\/+/, "");
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

/** The address with a new path on it. */
function joinPath(address: string, pathAndQuery: string): string {
  const withScheme = /^https?:\/\//i.test(address) ? address : `http://${address}`;
  try {
    const u = new URL(withScheme);
    return `${u.protocol}//${u.host}${pathAndQuery.startsWith("/") ? pathAndQuery : `/${pathAndQuery}`}`;
  } catch {
    return address;
  }
}

function setupNote(c: PreviewConfig): string {
  if (location.protocol === "https:" && !c.publicUrl) {
    return `To preview over this https address, run this once on the computer: tailscale serve --bg --https=${c.httpsPort} http://127.0.0.1:${c.port}`;
  }
  return `Clod's preview port isn't reachable from this device (${previewOrigin(c)}).`;
}
