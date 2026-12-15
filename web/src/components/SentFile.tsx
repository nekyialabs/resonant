import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Pause,
  Play,
  Presentation,
  X,
  type LucideIcon,
} from "lucide-react";
import { VOICE_NOTE_TOOL, type ToolItem } from "../transcript";
import { sessionApiBase } from "../api";
import { useWorkbench } from "../workbench";
import { isTouch } from "../mobile";
import { attachedPictures, formatBytes, kindOf, sentOf, sentText, sentUrl, typeLabel, type SentRef } from "../sentFiles";
import "../sent-files.css";

// A file Claude sent with send_file, as the conversation shows it: a picture inline (tap for the
// viewer, where a long press saves it to the phone's photos), audio and video that play in place,
// and a card for everything else that opens or downloads it.

export function SentFileBlock({ tool }: { tool: ToolItem }) {
  const wb = useWorkbench();
  const base = wb ? sessionApiBase(wb.sessionId) : "/api";
  const file = sentOf(tool);
  const note = typeof tool.input.note === "string" && tool.input.note.trim() ? tool.input.note.trim() : null;
  const spoken = tool.name === VOICE_NOTE_TOOL;
  const asked = spoken ? "the voice note" : typeof tool.input.name === "string" && tool.input.name ? tool.input.name : String(tool.input.path ?? "a file").split(/[\\/]/).pop();
  if (!tool.result) {
    return (
      <div className="mini-card sent-pending">
        <FileIcon mime={spoken ? "audio/mpeg" : ""} size={14} />
        <span className="n shine">{spoken ? "Recording a voice note…" : `Sending ${asked}…`}</span>
      </div>
    );
  }
  if (!file) {
    return (
      <div className="mini-card fail">
        <CircleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="n">Couldn't send {asked}</span>
        <span className="mini-why">{sentText(tool.result.text).slice(0, 300)}</span>
      </div>
    );
  }
  return <SentFile file={file} base={base} note={note} label={spoken ? "Voice note" : undefined} />;
}

/** label: what the card calls it, when not the file's own name (a voice note). */
export function SentFile({ file, base, note, label }: { file: SentRef; base: string; note?: string | null; label?: string }) {
  const [viewing, setViewing] = useState(false);
  const kind = kindOf(file.mime);
  const url = sentUrl(base, file);
  const meta = [typeLabel(file), formatBytes(file.bytes)].filter(Boolean).join(" · ");
  const save = (
    <a className="btn icon sm muted sent-dl" href={sentUrl(base, file, true)} download={file.name} aria-label={`Download ${file.name}`} title="Download">
      <Download size={15} strokeWidth={1.75} aria-hidden="true" />
    </a>
  );
  let body;
  if (kind === "image") {
    body = (
      <figure className="sent-img">
        <button className="sent-img-open" onClick={() => setViewing(true)} aria-label={`Open ${file.name}`}>
          <img src={url} alt={file.name} loading="lazy" decoding="async" />
        </button>
        <figcaption>
          <span className="n" title={file.name}>
            {file.name}
          </span>
          <span className="m">{formatBytes(file.bytes)}</span>
          {save}
        </figcaption>
      </figure>
    );
  } else if (kind === "video") {
    body = (
      <figure className="sent-img sent-video">
        <video src={url} controls playsInline preload="metadata" aria-label={file.name} />
        <figcaption>
          <span className="n" title={file.name}>
            {file.name}
          </span>
          <span className="m">{formatBytes(file.bytes)}</span>
          {save}
        </figcaption>
      </figure>
    );
  } else if (kind === "audio") {
    body = <AudioPlayer file={file} url={url} save={save} label={label} />;
  } else {
    // A PDF opens in the viewer on a computer and in its own tab on a phone, where the
    // phone's own PDF reader is better than anything a page can draw.
    const opens = kind === "pdf" || kind === "text";
    body = (
      <div className={`sent-card ${kind}`}>
        <div className="sent-row">
          <a
            className="sent-main"
            href={opens ? url : sentUrl(base, file, true)}
            target={opens ? "_blank" : undefined}
            rel="noopener"
            download={opens ? undefined : file.name}
            onClick={(e) => {
              if (kind === "pdf" && !isTouch()) {
                e.preventDefault();
                setViewing(true);
              }
            }}
            title={opens ? `Open ${file.name}` : `Download ${file.name}`}
          >
            <CardFace file={file} meta={meta} />
            {opens && <ExternalLink className="open" size={15} strokeWidth={1.75} aria-hidden="true" />}
          </a>
          {save}
        </div>
      </div>
    );
  }
  return (
    <div className="sent">
      {body}
      {note && <p className="sent-note">{note}</p>}
      {viewing && <FileViewer files={[file]} base={base} onClose={() => setViewing(false)} />}
    </div>
  );
}

/**
 * Two or more pictures Claude sent one after another: square tiles in a grid, like a photo
 * message. A tap opens the viewer on that picture; swipe or the arrows go through the rest.
 */
export function SentPictures({ tools }: { tools: ToolItem[] }) {
  const wb = useWorkbench();
  const base = wb ? sessionApiBase(wb.sessionId) : "/api";
  const files = tools.map(sentOf).filter((f): f is SentRef => Boolean(f));
  const notes = [...new Set(tools.map((t) => (typeof t.input.note === "string" ? t.input.note.trim() : "")).filter(Boolean))];
  const [viewing, setViewing] = useState<number | null>(null);
  const shown = files.slice(0, 9);
  const more = files.length - shown.length;
  return (
    <div className="sent sent-grid-wrap">
      <div className={`sent-grid n${Math.min(shown.length, 9)}`}>
        {shown.map((f, i) => (
          <button key={f.id} className="sent-tile" onClick={() => setViewing(i)} aria-label={`Open ${f.name}, ${i + 1} of ${files.length}`}>
            <img src={sentUrl(base, f)} alt={f.name} loading="lazy" decoding="async" />
            {more > 0 && i === shown.length - 1 && <span className="more">+{more}</span>}
          </button>
        ))}
      </div>
      <p className="sent-grid-cap">
        {files.length} pictures · {formatBytes(files.reduce((n, f) => n + f.bytes, 0))}
      </p>
      {notes.map((n) => (
        <p className="sent-note" key={n}>
          {n}
        </p>
      ))}
      {viewing !== null && <FileViewer files={files} start={viewing} base={base} onClose={() => setViewing(null)} />}
    </div>
  );
}

/**
 * Pictures attached to a message (yours, in the conversation): square thumbnails side by side,
 * cropped from the middle, so tall screenshots don't fill the screen. A tap opens the viewer on
 * that picture full size, where pinch zooms and a swipe goes through the rest.
 */
export function AttachedPictures({ images }: { images: string[] }) {
  const files = useMemo(() => attachedPictures(images), [images]);
  const [viewing, setViewing] = useState<number | null>(null);
  if (!files.length) return null;
  const shown = files.slice(0, 9);
  const more = files.length - shown.length;
  const n = shown.length;
  // One, two or three in a row; four as two by two; more in rows of three.
  const cols = n === 4 ? 2 : Math.min(n, 3);
  return (
    <div className={`pics c${cols}${n === 1 ? " one" : ""}`}>
      {shown.map((f, i) => (
        <button key={f.id} className="sent-tile" onClick={() => setViewing(i)} aria-label={files.length > 1 ? `Open picture ${i + 1} of ${files.length}` : "Open the picture"}>
          <img src={f.src} alt="" decoding="async" />
          {more > 0 && i === n - 1 && <span className="more">+{more}</span>}
        </button>
      ))}
      {viewing !== null && <FileViewer files={files} start={viewing} base="" onClose={() => setViewing(null)} />}
    </div>
  );
}

/** A song or a voice memo: one slim row with Resonant's own play button and a waveform to seek on. */
export function AudioPlayer({
  file,
  url,
  save = null,
  className = "",
  seconds,
  label,
}: {
  file: SentRef;
  url: string;
  save?: React.ReactNode;
  className?: string;
  seconds?: number;
  label?: string;
}) {
  const shown = label ?? file.name;
  const el = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [rawDur, setDur] = useState<number | null>(null);
  let dur = rawDur;
  const [pos, setPos] = useState(0);
  const [failed, setFailed] = useState(false);
  // A made-up waveform, steady per file, so the row looks like sound (as Home's voice notes do).
  const bars = useMemo(() => {
    let h = 0;
    for (const ch of file.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return Array.from({ length: 40 }, (_, i) => 28 + (((h >> (i % 24)) ^ Math.imul(i + 1, 2654435761)) >>> 0) % 68);
  }, [file.id]);
  // A browser's own recording (WebM from Chrome) says its length is Infinity until played
  // through, so the length Resonant heard stands in.
  if ((dur === null || !Number.isFinite(dur)) && seconds) dur = seconds;
  const known = dur !== null && Number.isFinite(dur) && dur > 0;
  const played = known ? (pos / dur!) * bars.length : 0;
  const seekTo = (clientX: number, target: HTMLElement) => {
    const a = el.current;
    if (!a || !known) return;
    const r = target.getBoundingClientRect();
    a.currentTime = clamp((clientX - r.left) / r.width, 0, 1) * dur!;
    setPos(a.currentTime);
  };
  return (
    <div className={`sent-audio ${className} ${playing ? "on" : ""}`}>
      <button
        className="play"
        aria-label={playing ? `Pause ${shown}` : `Play ${shown}`}
        disabled={failed}
        onClick={() => {
          const a = el.current;
          if (!a) return;
          if (a.paused) void a.play().catch(() => setFailed(true));
          else a.pause();
        }}
      >
        {playing ? <Pause size={14} strokeWidth={2} fill="currentColor" aria-hidden="true" /> : <Play size={14} strokeWidth={2} fill="currentColor" aria-hidden="true" />}
      </button>
      <span className="mid">
        <span className="top">
          <b title={file.bytes ? `${shown} · ${formatBytes(file.bytes)}` : shown}>{shown}</b>
          <span className="d">{failed ? "Can't play here" : known ? (pos > 0 ? `${fmtTime(pos)} / ${fmtTime(dur!)}` : fmtTime(dur!)) : "–:––"}</span>
        </span>
        <span
          className="wave"
          role="slider"
          tabIndex={0}
          aria-label={`Position in ${shown}`}
          aria-valuemin={0}
          aria-valuemax={known ? Math.round(dur!) : 0}
          aria-valuenow={Math.round(pos)}
          aria-valuetext={known ? `${fmtTime(pos)} of ${fmtTime(dur!)}` : undefined}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            seekTo(e.clientX, e.currentTarget);
          }}
          onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && seekTo(e.clientX, e.currentTarget)}
          onKeyDown={(e) => {
            const a = el.current;
            if (!a || !known || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
            e.preventDefault();
            a.currentTime = clamp(a.currentTime + (e.key === "ArrowRight" ? 5 : -5), 0, dur!);
            setPos(a.currentTime);
          }}
        >
          {bars.map((h, i) => (
            <i key={i} className={i < played ? "p" : ""} style={{ height: `${h}%` }} />
          ))}
        </span>
      </span>
      {save}
      <audio
        ref={el}
        src={url}
        preload="metadata"
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
        onDurationChange={(e) => setDur(e.currentTarget.duration)}
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => setFailed(true)}
        onEnded={() => {
          setPlaying(false);
          setPos(0);
        }}
      />
    </div>
  );
}

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function CardFace({ file, meta }: { file: SentRef; meta: string }) {
  return (
    <>
      <span className="thumb">
        <FileIcon mime={file.mime} name={file.name} size={20} />
      </span>
      <span className="t">
        <b title={file.name}>{file.name}</b>
        <small>{meta}</small>
      </span>
    </>
  );
}

export function FileIcon({ mime, name = "", size }: { mime: string; name?: string; size: number }) {
  const Icon = iconFor(mime, name);
  return <Icon size={size} strokeWidth={1.75} aria-hidden="true" />;
}

function iconFor(mime: string, name: string): LucideIcon {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (mime.startsWith("image/")) return FileImage;
  if (mime.startsWith("audio/")) return FileAudio;
  if (mime.startsWith("video/")) return FileVideo;
  if (/zip|tar|gzip|7z|rar/.test(mime)) return FileArchive;
  if (/sheet|excel|csv|numbers|tab-separated/.test(mime)) return FileSpreadsheet;
  if (/presentation|powerpoint|keynote/.test(mime)) return Presentation;
  if (/json|xml|yaml|html/.test(mime) || /^(js|ts|tsx|py|sh|css|c|rs|go)$/.test(ext)) return FileCode;
  if (/pdf|word|document|text|rtf|epub|pages/.test(mime)) return FileText;
  return File;
}

// ── The viewer ──

interface View {
  scale: number;
  x: number;
  y: number;
  /** How far a one-finger swipe has pulled the picture down (or up), to close. */
  pull: number;
  /** How far a sideways swipe has pulled it, to the next or previous picture. */
  side: number;
}
const REST: View = { scale: 1, x: 0, y: 0, pull: 0, side: 0 };
const CLOSE_PULL = 110;
const TURN_PULL = 60;
const MAX_ZOOM = 5;

/**
 * A file full screen, over everything. Pictures are a real <img> of the file itself, so a long
 * press saves it to the phone's photos. Esc, the close button, a tap beside the picture, or a
 * swipe up or down closes it. Pinch or double-tap zooms; drag moves a zoomed picture. With
 * several files, a sideways swipe, the arrow keys or the side buttons go through them.
 */
export function FileViewer({ files, start = 0, base, onClose }: { files: SentRef[]; start?: number; base: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(clamp(start, 0, files.length - 1));
  const file = files[index];
  const many = files.length > 1;
  const kind = kindOf(file.mime);
  const url = sentUrl(base, file);
  const touch = isTouch();
  const [view, setView] = useState<View>(REST);
  const [settling, setSettling] = useState(false);
  const [hint, setHint] = useState(touch && kind === "image");
  const [broken, setBroken] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ x: number; y: number; view: View; dist?: number; moved: boolean; onPicture: boolean; axis?: "x" | "y" } | null>(null);
  const lastTap = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(false), 2600);
    return () => clearTimeout(t);
  }, [hint]);

  const settle = (v: View) => {
    setSettling(true);
    setView(v);
  };
  const go = (step: number) => {
    const next = index + step;
    if (next < 0 || next >= files.length) return settle(REST);
    setSettling(false);
    setView(REST);
    setBroken(false);
    setIndex(next);
  };
  const zoomAt = (clientX: number, clientY: number, scale: number) => {
    // Keep the point under the finger (or cursor) where it is.
    const v = viewRef.current;
    const cx = clientX - window.innerWidth / 2;
    const cy = clientY - window.innerHeight / 2;
    const k = scale / v.scale;
    settle(scale <= 1 ? REST : { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k, pull: 0, side: 0 });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (kind !== "image") return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setSettling(false);
    const pts = [...pointers.current.values()];
    const onPicture = (e.target as HTMLElement).tagName === "IMG";
    if (pts.length === 1) gesture.current = { x: e.clientX, y: e.clientY, view: viewRef.current, moved: false, onPicture };
    else if (pts.length === 2) gesture.current = { ...mid(pts), view: viewRef.current, dist: dist(pts), moved: true, onPicture };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length >= 2 && g.dist) {
      const m = mid(pts);
      const scale = clamp((g.view.scale * dist(pts)) / g.dist, 1, MAX_ZOOM);
      const cx = g.x - window.innerWidth / 2;
      const cy = g.y - window.innerHeight / 2;
      const k = scale / g.view.scale;
      setView({ scale, x: cx - (cx - g.view.x) * k + (m.x - g.x), y: cy - (cy - g.view.y) * k + (m.y - g.y), pull: 0, side: 0 });
      return;
    }
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 6) return;
    g.moved = true;
    if (g.view.scale > 1) setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
    else {
      g.axis ??= Math.abs(dy) >= Math.abs(dx) ? "y" : "x";
      if (g.axis === "y") setView({ ...REST, pull: dy });
      else if (many) setView({ ...REST, side: dx });
    }
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (pointers.current.size === 1 && g?.dist) {
      // One finger lifted from a pinch: the other carries on as a drag from here.
      const [p] = [...pointers.current.values()];
      gesture.current = { x: p.x, y: p.y, view: viewRef.current, moved: true, onPicture: g.onPicture };
      return;
    }
    if (pointers.current.size) return;
    gesture.current = null;
    const v = viewRef.current;
    if (e.type === "pointercancel") return settle(v.scale > 1 ? { ...v, pull: 0 } : REST);
    if (v.scale === 1 && Math.abs(v.pull) > CLOSE_PULL) return onClose();
    if (v.scale === 1 && Math.abs(v.side) > TURN_PULL) return go(v.side < 0 ? 1 : -1);
    if (!g?.moved) {
      // A tap: twice on the picture zooms; once beside it closes.
      const now = Date.now();
      if (g?.onPicture && now - lastTap.current < 300) {
        lastTap.current = 0;
        return zoomAt(e.clientX, e.clientY, v.scale > 1 ? 1 : 2.5);
      }
      lastTap.current = now;
      if (!g?.onPicture && v.scale === 1) return onClose();
    }
    settle(v.scale < 1.05 ? REST : { ...v, pull: 0, side: 0 });
  };

  const fade = kind === "image" ? 1 - Math.min(Math.abs(view.pull) / 400, 0.7) : 1;
  const imgStyle: CSSProperties = {
    transform: `translate3d(${view.x + view.side}px, ${view.y + view.pull}px, 0) scale(${view.scale})`,
    transition: settling ? "transform 220ms var(--curve)" : "none",
  };
  return (
    <dialog
      ref={ref}
      className={`fv ${kind}`}
      aria-label={file.name}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onKeyDown={(e) => {
        if (!many || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        go(e.key === "ArrowRight" ? 1 : -1);
      }}
    >
      <div className="fv-bg" style={{ opacity: fade }} aria-hidden="true" />
      <div className="fv-bar" style={{ opacity: view.pull ? fade : 1 }}>
        <span className="fv-name">
          <b title={file.name}>{file.name}</b>
          <small>{[many ? `${index + 1} of ${files.length}` : typeLabel(file), formatBytes(file.bytes)].filter(Boolean).join(" · ")}</small>
        </span>
        {(kind === "pdf" || kind === "text") && (
          <a className="fv-btn" href={url} target="_blank" rel="noopener" aria-label="Open in a new tab" title="Open in a new tab">
            <ExternalLink size={18} strokeWidth={1.75} aria-hidden="true" />
          </a>
        )}
        <a className="fv-btn" href={sentUrl(base, file, true)} download={file.name} aria-label={`Download ${file.name}`} title="Download">
          <Download size={18} strokeWidth={1.75} aria-hidden="true" />
        </a>
        <button className="fv-btn" onClick={onClose} aria-label="Close" title="Close (Esc)" autoFocus>
          <X size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div
        className="fv-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClick={(e) => {
          // Beside the file (not on the picture, a player or a button) closes, for a mouse too.
          if (kind !== "image" && e.target === e.currentTarget) onClose();
        }}
      >
        {kind === "image" && !broken && (
          <img key={file.id} className="fv-img" src={url} alt={file.name} style={imgStyle} draggable={false} onError={() => setBroken(true)} />
        )}
        {kind === "video" && <video className="fv-media" src={url} controls autoPlay playsInline />}
        {kind === "pdf" && !touch && <iframe className="fv-pdf" src={url} title={file.name} />}
        {(broken || kind === "audio" || kind === "text" || kind === "other" || (kind === "pdf" && touch)) && (
          <div className="fv-file">
            <span className="fv-file-icon">
              <FileIcon mime={file.mime} name={file.name} size={40} />
            </span>
            <b>{file.name}</b>
            <small>{broken ? "This picture couldn't be shown." : [typeLabel(file), formatBytes(file.bytes)].filter(Boolean).join(" · ")}</small>
            {kind === "audio" && <AudioPlayer file={file} url={url} save={null} />}
            <div className="fv-file-actions">
              {(kind === "pdf" || kind === "text") && (
                <a className="btn primary" href={url} target="_blank" rel="noopener">
                  <ExternalLink size={15} strokeWidth={1.75} aria-hidden="true" /> Open
                </a>
              )}
              <a className={`btn ${kind === "pdf" || kind === "text" ? "" : "primary"}`} href={sentUrl(base, file, true)} download={file.name}>
                <Download size={15} strokeWidth={1.75} aria-hidden="true" /> Download
              </a>
            </div>
          </div>
        )}
      </div>
      {many && !touch && (
        <>
          <button className="fv-btn fv-nav prev" onClick={() => go(-1)} disabled={index === 0} aria-label="Previous picture" title="Previous (←)">
            <ChevronLeft size={22} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button className="fv-btn fv-nav next" onClick={() => go(1)} disabled={index === files.length - 1} aria-label="Next picture" title="Next (→)">
            <ChevronRight size={22} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </>
      )}
      {many && (
        <div className="fv-dots" aria-hidden="true">
          {files.map((f, i) => (
            <i key={f.id} className={i === index ? "on" : ""} />
          ))}
        </div>
      )}
      {hint && (
        <p className="fv-hint" role="status">
          Press and hold the picture to save it
        </p>
      )}
    </dialog>
  );
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const dist = (p: { x: number; y: number }[]) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
const mid = (p: { x: number; y: number }[]) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
