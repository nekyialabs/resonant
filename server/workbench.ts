import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { fileKey, revertFile, sessionChanges } from "./changes.js";
import { isSessionId, sessionInfo } from "./sessions.js";

// Routes behind the side panel (the Workbench). index.ts calls registerWorkbench(app).
//
//   GET  /api/sessions/:id/changes          each file the session changed: before and now
//   POST /api/sessions/:id/revert {path}     put one file back as it was before the session
//   GET  /api/sessions/:id/files?path=dir    list a folder inside the session's folder
//   GET  /api/sessions/:id/file?path=file    read a text file inside the session's folder
//   GET  /api/sessions/:id/raw?path=file     an image inside the session's folder
//   POST /api/open {sessionId, path, line?}  open a file or folder in the editor on this computer

const MAX_TEXT_BYTES = 1_000_000;
const MAX_ENTRIES = 1000;
const HIDDEN = new Set([".git"]);
const IMAGES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};

export function registerWorkbench(app: Express): void {
  app.get("/api/sessions/:id/changes", requireAuth, async (req, res, next) => {
    try {
      const id = sessionParam(req, res);
      if (!id) return;
      res.json({ files: await sessionChanges(id) });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/sessions/:id/revert", requireAuth, async (req, res, next) => {
    try {
      const id = sessionParam(req, res);
      if (!id) return;
      const file = req.body?.path;
      if (typeof file !== "string" || !path.isAbsolute(file)) {
        res.status(400).json({ error: "Which file?" });
        return;
      }
      const result = await revertFile(id, file, req.body?.force === true);
      if (result.ok) res.json({ ok: true });
      else res.status(result.status).json({ error: result.error, drifted: result.drifted ?? false });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/sessions/:id/files", requireAuth, async (req, res, next) => {
    try {
      const target = await insideSession(req, res);
      if (!target) return;
      const entries = await fs.promises.readdir(target.full, { withFileTypes: true });
      const list = entries
        .filter((e) => !HIDDEN.has(e.name))
        .map((e) => ({ name: e.name, dir: e.isDirectory() }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
      res.json({ root: target.root, path: target.rel, entries: list.slice(0, MAX_ENTRIES), more: Math.max(0, list.length - MAX_ENTRIES) });
    } catch (err) {
      if (isMissing(err)) res.status(404).json({ error: "That folder isn't there any more." });
      else next(err);
    }
  });

  app.get("/api/sessions/:id/file", requireAuth, async (req, res, next) => {
    try {
      const target = await insideSession(req, res);
      if (!target) return;
      const stat = await fs.promises.stat(target.full);
      if (!stat.isFile()) {
        res.status(400).json({ error: "Not a file" });
        return;
      }
      const base = { path: target.rel, full: target.full, size: stat.size, mtimeMs: stat.mtimeMs };
      const image = IMAGES[path.extname(target.full).toLowerCase()];
      if (stat.size > MAX_TEXT_BYTES) {
        res.json({ ...base, kind: image ? "image" : "large" });
        return;
      }
      const buf = await fs.promises.readFile(target.full);
      if (image && image !== "image/svg+xml") {
        res.json({ ...base, kind: "image" });
        return;
      }
      if (buf.includes(0)) {
        res.json({ ...base, kind: "binary" });
        return;
      }
      res.json({ ...base, kind: "text", text: buf.toString("utf8") });
    } catch (err) {
      if (isMissing(err)) res.status(404).json({ error: "That file isn't there any more." });
      else next(err);
    }
  });

  app.get("/api/sessions/:id/raw", requireAuth, async (req, res, next) => {
    try {
      const target = await insideSession(req, res);
      if (!target) return;
      const type = IMAGES[path.extname(target.full).toLowerCase()];
      if (!type) {
        res.status(415).json({ error: "Only images are served raw" });
        return;
      }
      // An SVG can carry script: never let it run with this page's origin.
      res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      res.setHeader("Cache-Control", "no-store");
      res.type(type).sendFile(target.full);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/open", requireAuth, async (req, res, next) => {
    try {
      const id = req.body?.sessionId;
      const file = req.body?.path;
      const line = Number(req.body?.line) || 0;
      if (!isSessionId(id) || typeof file !== "string" || !path.isAbsolute(file)) {
        res.status(400).json({ error: "Which file?" });
        return;
      }
      // Only files the session's own folder holds, or files the session changed.
      const info = await sessionInfo(id);
      const root = info?.cwd ? path.resolve(info.cwd) : null;
      const inside = root && isInside(root, path.resolve(file));
      if (!inside && !(await sessionChanges(id)).some((c) => fileKey(c.path) === fileKey(file))) {
        res.status(403).json({ error: "That file isn't part of this session." });
        return;
      }
      if (!fs.existsSync(file)) {
        res.status(404).json({ error: "That file isn't there any more." });
        return;
      }
      await openInEditor(file, line);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });
}

function sessionParam(req: Request, res: Response): string | null {
  const id = String(req.params.id);
  if (!isSessionId(id)) {
    res.status(404).json({ error: "Unknown session" });
    return null;
  }
  return id;
}

/** Resolves ?path= inside the session's folder, refusing anything that leads outside it. */
async function insideSession(req: Request, res: Response): Promise<{ root: string; full: string; rel: string } | null> {
  const id = sessionParam(req, res);
  if (!id) return null;
  const info = await sessionInfo(id);
  if (!info?.cwd) {
    res.status(404).json({ error: "This session has no folder" });
    return null;
  }
  const rel = typeof req.query.path === "string" ? req.query.path : "";
  let root: string;
  let full: string;
  try {
    root = await fs.promises.realpath(info.cwd);
    full = await fs.promises.realpath(path.resolve(root, rel));
  } catch (err) {
    if (isMissing(err)) res.status(404).json({ error: "That isn't there any more." });
    else res.status(400).json({ error: "Can't open that path" });
    return null;
  }
  if (!isInside(root, full) && full !== root) {
    res.status(403).json({ error: "That's outside this session's folder." });
    return null;
  }
  return { root, full, rel: path.relative(root, full).split(path.sep).join("/") };
}

function isInside(root: string, full: string) {
  const r = fileKey(root).replace(/\/+$/, "") + "/";
  return fileKey(full).startsWith(r) || fileKey(full) === r.slice(0, -1);
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";

/**
 * Opens a file at a line in the editor on this computer: CLOD_EDITOR if set (a command
 * that takes "--goto path:line" like VS Code or Cursor), otherwise VS Code's `code`.
 */
function openInEditor(file: string, line: number): Promise<void> {
  const editor = process.env.CLOD_EDITOR || "code";
  const target = line > 0 && fs.statSync(file).isFile() ? `${file}:${line}` : file;
  const args = line > 0 ? ["--goto", target] : [target];
  return new Promise((resolve, reject) => {
    let child;
    if (process.platform === "win32") {
      // `code` is a .cmd script on Windows, which only cmd.exe can start. Refuse anything
      // cmd.exe would read as syntax rather than quote it and hope.
      if (/["%^&|<>!\r\n]/.test(target) || /["%^&|<>!\r\n]/.test(editor)) {
        reject(new Error("That path has characters Clod won't pass to the editor command."));
        return;
      }
      const line = [editor, ...args.map((a) => `"${a}"`)].join(" ");
      child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { windowsVerbatimArguments: true, detached: true, stdio: "ignore", windowsHide: true });
    } else {
      child = spawn(editor, args, { detached: true, stdio: "ignore" });
    }
    child.once("error", (err) => reject(new Error(`Couldn't start the editor (${editor}): ${err.message}`)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
