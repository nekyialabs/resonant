import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { agentsForFolder, commandsForFolder } from "./mods.js";
import { sessionEnv } from "./runner.js";

// Folders on this machine, for the composer and the New session page. index.ts calls registerFolders(app).
//
//   GET /api/folder?path=dir           a folder's subfolders, its parent and its git branch (home when no path)
//   GET /api/folder/icon?cwd=dir       the project's own favicon, or 204 when it has none
//   GET /api/folder/files?cwd=dir&q=   files and folders matching q, for @ mentions
//   GET /api/folder/commands?cwd=dir   the "/" commands a new session there would have

const MAX_DIRS = 500;
const MAX_FILES = 50_000;
const LIST_FRESH_MS = 20_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".next", ".turbo", ".cache", "dist", "build", "out", "coverage", "__pycache__", ".venv", "venv", "target"]);

/** Where projects usually keep their icon, most specific first. */
const ICON_PLACES = [
  "favicon.svg",
  "favicon.ico",
  "favicon.png",
  "public/favicon.svg",
  "public/favicon.ico",
  "public/favicon.png",
  "app/favicon.ico",
  "app/icon.svg",
  "app/icon.png",
  "src/app/favicon.ico",
  "src/app/icon.svg",
  "src/app/icon.png",
  "static/favicon.svg",
  "static/favicon.ico",
  "static/favicon.png",
  "assets/favicon.svg",
  "assets/favicon.ico",
  "assets/favicon.png",
  "web/public/favicon.svg",
  "web/public/favicon.ico",
  "web/public/favicon.png",
  "apps/web/public/favicon.svg",
  "apps/web/public/favicon.ico",
  "apps/web/public/favicon.png",
];
const ICON_TYPES: Record<string, string> = { ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png" };
const MAX_ICON_BYTES = 256 * 1024;

export function registerFolders(app: Express): void {
  app.get("/api/folder", requireAuth, async (req, res, next) => {
    try {
      const asked = typeof req.query.path === "string" && req.query.path.trim() ? req.query.path.trim() : os.homedir();
      if (!path.isAbsolute(asked)) {
        res.status(400).json({ error: "Give the whole path, from the drive or /." });
        return;
      }
      const dir = path.resolve(asked);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const error = code === "ENOENT" ? "That folder isn't there." : code === "ENOTDIR" ? "That's a file, not a folder." : "Resonant can't open that folder.";
        res.status(code === "ENOENT" ? 404 : 400).json({ error });
        return;
      }
      const dirs = entries
        .filter((e) => e.isDirectory() || (e.isSymbolicLink() && isDirSync(path.join(dir, e.name))))
        .map((e) => e.name)
        // Hidden folders last; they're rarely where a project lives.
        .sort((a, b) => Number(a.startsWith(".")) - Number(b.startsWith(".")) || a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
      const parent = path.dirname(dir);
      res.json({
        path: dir,
        parent: parent === dir ? null : parent,
        home: os.homedir(),
        sep: path.sep,
        dirs: dirs.slice(0, MAX_DIRS),
        more: Math.max(0, dirs.length - MAX_DIRS),
        branch: gitBranch(dir),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/folder/icon", requireAuth, (req, res) => {
    const root = folderParam(req, res);
    if (!root) return;
    const file = findIcon(root);
    if (!file) {
      res.setHeader("Cache-Control", "private, max-age=600");
      res.status(204).end();
      return;
    }
    // An SVG can carry script: never let it run with this page's origin.
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.type(ICON_TYPES[path.extname(file).toLowerCase()]).sendFile(file);
  });

  app.get("/api/folder/commands", requireAuth, async (req, res, next) => {
    try {
      const root = folderParam(req, res);
      if (!root) return;
      res.json({ commands: await commandsForFolder(root, sessionEnv()), agents: agentsForFolder(root) });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/folder/files", requireAuth, async (req, res, next) => {
    try {
      const root = folderParam(req, res);
      if (!root) return;
      const q = typeof req.query.q === "string" ? req.query.q.slice(0, 200) : "";
      const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
      const list = await projectFiles(root);
      res.json({ files: matchFiles(list.files, q, limit), truncated: list.truncated });
    } catch (err) {
      next(err);
    }
  });
}

function folderParam(req: Request, res: Response): string | null {
  const cwd = typeof req.query.cwd === "string" ? req.query.cwd : "";
  if (!cwd || !path.isAbsolute(cwd) || !isDirSync(cwd)) {
    res.status(400).json({ error: "Which folder?" });
    return null;
  }
  return path.resolve(cwd);
}

function isDirSync(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function findIcon(root: string): string | null {
  for (const rel of ICON_PLACES) {
    const file = path.join(root, rel);
    try {
      const stat = fs.statSync(file);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_ICON_BYTES) return file;
    } catch {
      // not here
    }
  }
  return null;
}

/** The branch checked out in a folder's repository, read from .git without running git. */
export function gitBranch(dir: string): string | null {
  let at = dir;
  for (let i = 0; i < 40; i++) {
    const dotGit = path.join(at, ".git");
    try {
      const stat = fs.statSync(dotGit);
      let gitDir = dotGit;
      if (stat.isFile()) {
        // A worktree or submodule: ".git" names the real folder.
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"));
        if (!m) return null;
        gitDir = path.resolve(at, m[1].trim());
      }
      const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
      const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
      return ref ? ref[1] : head ? `detached at ${head.slice(0, 7)}` : null;
    } catch {
      // no repository at this level
    }
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

interface FileList {
  files: string[];
  truncated: boolean;
}
const lists = new Map<string, { at: number; list: Promise<FileList> }>();

/** Every file in a project, relative and with "/" separators: git's list when it's a repository. */
function projectFiles(root: string): Promise<FileList> {
  const hit = lists.get(root);
  if (hit && Date.now() - hit.at < LIST_FRESH_MS) return hit.list;
  const list = gitFiles(root).then((files) => files ?? walkFiles(root));
  lists.set(root, { at: Date.now(), list });
  list.catch(() => lists.delete(root));
  if (lists.size > 50) lists.delete(lists.keys().next().value!);
  return list;
}

function gitFiles(root: string): Promise<FileList | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 10_000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        const files = stdout.split("\0").filter(Boolean);
        resolve({ files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES });
      },
    );
  });
}

async function walkFiles(root: string): Promise<FileList> {
  const files: string[] = [];
  const queue = [""];
  while (queue.length && files.length < MAX_FILES) {
    const rel = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && rel.split("/").length < 12) queue.push(child);
      } else if (e.isFile()) {
        files.push(child);
      }
    }
  }
  return { files, truncated: files.length >= MAX_FILES };
}

export interface FileMatch {
  path: string;
  dir: boolean;
}

/**
 * Files and folders for an @ mention, best first: name starts with the query, name contains it,
 * path contains it, then the letters in order. An empty query lists the top of the project.
 */
export function matchFiles(files: string[], query: string, limit: number): FileMatch[] {
  const q = query.toLowerCase().replace(/\\/g, "/");
  const dirs = new Set<string>();
  for (const f of files) {
    let i = f.lastIndexOf("/");
    while (i > 0) {
      const d = f.slice(0, i);
      if (dirs.has(d)) break;
      dirs.add(d);
      i = d.lastIndexOf("/");
    }
  }
  const all: FileMatch[] = [...[...dirs].map((d) => ({ path: d, dir: true })), ...files.map((f) => ({ path: f, dir: false }))];
  if (!q) {
    return all
      .filter((m) => !m.path.includes("/"))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path))
      .slice(0, limit);
  }
  const scored: { m: FileMatch; score: number }[] = [];
  for (const m of all) {
    const p = m.path.toLowerCase();
    const name = p.slice(p.lastIndexOf("/") + 1);
    let score: number;
    if (name === q) score = 0;
    else if (name.startsWith(q)) score = 1;
    else if (name.includes(q)) score = 2;
    else if (p.startsWith(q)) score = 3;
    else if (p.includes(q)) score = 4;
    else if (subsequence(q, p)) score = 6;
    else continue;
    scored.push({ m, score: score + p.split("/").length * 0.01 + (m.dir ? 0.5 : 0) });
  }
  scored.sort((a, b) => a.score - b.score || a.m.path.length - b.m.path.length || a.m.path.localeCompare(b.m.path));
  return scored.slice(0, limit).map((s) => s.m);
}

function subsequence(q: string, s: string): boolean {
  let i = 0;
  for (const ch of s) if (ch === q[i] && ++i === q.length) return true;
  return false;
}
