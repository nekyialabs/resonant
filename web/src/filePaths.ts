// File paths in Claude's replies, so they can open the file. Only two places count, as in
// T3 Code: a code span that is nothing but a path (`server/runner.ts:581`), and a Markdown
// link whose address is a path ([runner.ts](server/runner.ts#L581)). Paths in running prose
// stay text: too many words look like file names.

export interface FileRef {
  /** As written, without the line: relative to the session's folder, or absolute. */
  path: string;
  line?: number;
  column?: number;
  endLine?: number;
}

const POSITION = /:(\d+)(?::(\d+)|-(\d+))?$/;
const HASH_POSITION = /^#L(\d+)(?:C(\d+)|-L?(\d+))?$/i;
const WINDOWS_ABS = /^[A-Za-z]:[\\/]/;
const EXTENSION = /\.[A-Za-z0-9_-]{1,12}$/;
// Files that carry no extension but are plainly files.
const BARE_NAMES = new Set([
  "Dockerfile",
  "Makefile",
  "Procfile",
  "Gemfile",
  "Rakefile",
  "LICENSE",
  "README",
  "CHANGELOG",
  "CODEOWNERS",
  "Justfile",
  "Vagrantfile",
]);
// A segment Claude shortened with "…" or "..." names no real file.
const ELIDED = /(^|[\\/])(\.{3,}|…)([\\/]|$)/;
// A segment of a path: letters in any script, digits, the punctuation file names use, and single
// spaces between words (only a link's address can hold those; a code span with a space is a command).
const SEGMENT = /^[\p{L}\p{M}\p{N}._$+@()[\]~-]+(?: [\p{L}\p{M}\p{N}._$+@()[\]~-]+)*$/u;
const VERSION = /^v?\d+(\.\d+)+$/;

function split(raw: string, hash = ""): FileRef {
  const m = POSITION.exec(raw) ?? HASH_POSITION.exec(hash);
  if (!m) return { path: raw };
  const line = Number(m[1]);
  const out: FileRef = { path: m.index !== undefined && POSITION.test(raw) ? raw.slice(0, m.index) : raw };
  if (line > 0) out.line = line;
  if (m[2]) out.column = Number(m[2]);
  if (m[3] && Number(m[3]) > line) out.endLine = Number(m[3]);
  return out;
}

export const isAbsolutePath = (p: string) => p.startsWith("/") || WINDOWS_ABS.test(p) || p.startsWith("~/");

/** Does this look like a file, rather than a word, a command, a web address or a version? */
function fileShaped(ref: FileRef, needSlash: boolean): boolean {
  const p = ref.path;
  if (!p || p.length > 400 || ELIDED.test(p)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p) || /^(mailto|data|javascript):/i.test(p)) return false;
  const body = WINDOWS_ABS.test(p) ? p.slice(3) : p.replace(/^(~\/|\.{1,2}\/|\/)/, "");
  const parts = body.split(/[\\/]/);
  // An empty segment is a doubled or trailing slash: a folder, or not a path at all.
  if (parts.some((s) => !(s === "." || s === ".." || SEGMENT.test(s)))) return false;
  const name = parts[parts.length - 1];
  const slashed = parts.length > 1 || isAbsolutePath(p) || /^\.{1,2}\//.test(p);
  if (needSlash && !slashed && ref.line === undefined) return false;
  // "example.com/page" is a web address, not a folder called example.com.
  if (
    !isAbsolutePath(p) &&
    !/^\.{1,2}\//.test(p) &&
    parts.length > 1 &&
    /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|dev|ai|app|co|uk|de|fr|jp|gov|edu)$/i.test(parts[0])
  )
    return false;
  if (VERSION.test(name)) return false;
  return EXTENSION.test(name) || BARE_NAMES.has(name) || name.startsWith(".");
}

/**
 * A code span that names a file: `server/runner.ts`, `runner.ts:581`, `/home/me/x.md`,
 * `C:\AI\clod\README.md`. A bare name with no folder and no line (`package.json`) doesn't, as in
 * T3 Code: it could be in any folder, and `res.json` or `process.env` look just the same.
 */
export function codeSpanFile(text: string): FileRef | null {
  const t = text.trim();
  if (!t || /[\s`<>"'|*?]/.test(t.replace(/^[A-Za-z]:\\/, "")) || t.length > 400) return null;
  const ref = split(WINDOWS_ABS.test(t) ? t : t.replace(/\\/g, "/"));
  return fileShaped(ref, true) ? ref : null;
}

/** A Markdown link's address that names a file in the session, not a web page. */
export function linkFile(href: string | undefined): FileRef | null {
  if (!href) return null;
  let h = href.trim();
  if (/^file:/i.test(h)) {
    try {
      const u = new URL(h);
      h = decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:\/)/, "$1") + u.hash;
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(h) && !WINDOWS_ABS.test(h)) return null;
  if (h.startsWith("#") || h.startsWith("//") || h.startsWith("?")) return null;
  const hashAt = h.indexOf("#");
  const path = hashAt < 0 ? h : h.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : h.slice(hashAt);
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    /* keep it as written */
  }
  const ref = split(decoded, hash);
  return fileShaped(ref, false) ? ref : null;
}

/** "runner.ts:581", what a file chip shows. */
export function fileLabel(ref: FileRef): string {
  const name = ref.path.split(/[\\/]/).filter(Boolean).pop() ?? ref.path;
  if (!ref.line) return name;
  return `${name}:${ref.line}${ref.endLine ? `-${ref.endLine}` : ""}`;
}

/**
 * The path the Files tab asks for: relative to the session's folder when it's inside, so the
 * viewer shows a short path; otherwise as written (the server refuses what's outside).
 */
export function panelPath(ref: FileRef, cwd: string | null): string {
  const p = ref.path.replace(/^\.\//, "");
  if (!cwd || !isAbsolutePath(p)) return p;
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  const root = norm(cwd);
  const full = norm(p);
  const windows = WINDOWS_ABS.test(root);
  const inside = windows ? full.toLowerCase().startsWith(root.toLowerCase() + "/") : full.startsWith(root + "/");
  return inside ? full.slice(root.length + 1) : p;
}
