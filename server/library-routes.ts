import fs from "node:fs";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { isSessionId } from "./sessions.js";
import { fileKey } from "./changes.js";
import {
  ARTIFACT_ID,
  addPin,
  cleanPin,
  findArtifactCall,
  fileArtifactType,
  getArtifact,
  keepFile,
  listLibrary,
  listPins,
  pendingNotes,
  promote,
  queueNote,
  removePin,
  saveEdit,
  syncSession,
} from "./library.js";
import { isInside, readForPanel, sendImage } from "./workbench.js";
import { sessionChanges } from "./changes.js";
import { sessionInfo } from "./sessions.js";
import { agentName } from "./clod-settings.js";

// Routes for the artifact library, pins and notes (library.ts). registerWorkbench calls this.
//
//   GET    /api/sessions/:id/artifacts             the session's kept artifacts, all versions
//   POST   /api/sessions/:id/artifacts/promote     {toolId} keep something Claude only showed
//   POST   /api/sessions/:id/artifacts/from-file   {path} keep an .html, .svg or .md file as an artifact
//   GET    /api/artifacts                          every kept artifact on this computer (no content)
//   GET    /api/artifacts/:sessionId/:id           one kept artifact, all versions
//   POST   /api/artifacts/:sessionId/:id/versions  {content, title?} save the person's own version
//   GET    /api/sessions/:id/notes                 notes waiting to go to Claude with the next message
//   GET    /api/pins                               what's pinned
//   POST   /api/pins                               {kind, ...} pin something
//   DELETE /api/pins?key=                          unpin
//   GET    /api/pinned/file?path=                  read a pinned file (it may be outside the session's folder)
//   GET    /api/pinned/raw?path=                   a pinned image

/** Longest artifact content put in a note to Claude in full. */
const NOTE_CONTENT = 50_000;

export function registerLibrary(app: Express): void {
  app.get("/api/sessions/:id/artifacts", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!isSessionId(id)) return void res.status(404).json({ error: "Unknown session" });
      res.json({ artifacts: await syncSession(id) });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/sessions/:id/artifacts/promote", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const toolId = req.body?.toolId;
      if (!isSessionId(id) || typeof toolId !== "string") return void res.status(400).json({ error: "Which artifact?" });
      const call = await findArtifactCall(id, toolId);
      if (!call) return void res.status(404).json({ error: "That artifact isn't in the session's saved history yet." });
      // Claude's own kept versions first, so the new one lands after them.
      await syncSession(id);
      const artifact = await promote(id, toolId, call.input, call.cwd);
      if (!artifact) return void res.status(400).json({ error: "That artifact can't be kept." });
      const last = artifact.versions[artifact.versions.length - 1];
      await queueNote(
        id,
        `Told ${agentName()} you kept "${last.title}"`,
        `The person kept "${last.title}", which you showed, so it's now a kept artifact (id ${artifact.id}, v${last.n}) beside the chat in Resonant. To make a new version, call the artifact tool with mode "keep" and id "${artifact.id}".`,
        `artifact:${artifact.id}`,
      );
      res.json({ artifact });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/sessions/:id/artifacts/from-file", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const file = req.body?.path;
      if (!isSessionId(id) || typeof file !== "string" || !path.isAbsolute(file)) return void res.status(400).json({ error: "Which file?" });
      if (!fileArtifactType(file)) return void res.status(400).json({ error: "Only .html, .svg and .md files can be kept as artifacts." });
      // Files in the session's folder, or ones the session changed.
      const info = await sessionInfo(id).catch(() => undefined);
      const cwd = info?.cwd ?? null;
      const inside = cwd && isInside(path.resolve(cwd), path.resolve(file));
      if (!inside && !(await sessionChanges(id)).some((c) => fileKey(c.path) === fileKey(file))) {
        return void res.status(403).json({ error: "That file isn't part of this session." });
      }
      let content: string;
      try {
        const stat = await fs.promises.stat(file);
        if (stat.size > 500_000) return void res.status(413).json({ error: "That file is too big to keep (500 KB at most)." });
        content = await fs.promises.readFile(file, "utf8");
      } catch {
        return void res.status(404).json({ error: "That file isn't there any more." });
      }
      await syncSession(id);
      const artifact = await keepFile(id, file, content, cwd);
      if (!artifact) return void res.status(400).json({ error: "That file can't be kept." });
      const last = artifact.versions[artifact.versions.length - 1];
      await queueNote(
        id,
        `Told ${agentName()} you kept ${last.title}`,
        `The person kept ${file} as an artifact in Resonant (id ${artifact.id}, v${last.n}), so it opens beside the chat with versions. It's a copy: later changes to the file don't update it. To publish a new version, call the artifact tool with mode "keep" and id "${artifact.id}".`,
        `artifact:${artifact.id}`,
      );
      res.json({ artifact });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/artifacts", requireAuth, async (_req, res, next) => {
    try {
      res.json({ artifacts: await listLibrary() });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/artifacts/:sessionId/:id", requireAuth, async (req, res, next) => {
    try {
      const ref = artifactParams(req, res);
      if (!ref) return;
      const artifact = await getArtifact(ref.sessionId, ref.id);
      if (!artifact) return void res.status(404).json({ error: "That artifact isn't in the library." });
      res.json({ artifact });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/artifacts/:sessionId/:id/versions", requireAuth, async (req, res, next) => {
    try {
      const ref = artifactParams(req, res);
      if (!ref) return;
      const content = req.body?.content;
      const title = typeof req.body?.title === "string" ? req.body.title : undefined;
      if (typeof content !== "string" || !content.trim()) return void res.status(400).json({ error: "There's nothing to save." });
      if (content.length > 500_000) return void res.status(413).json({ error: "That's too long to save (500,000 characters at most)." });
      const artifact = await saveEdit(ref.sessionId, ref.id, content, title);
      if (!artifact) return void res.status(404).json({ error: "That artifact isn't in the library." });
      const last = artifact.versions[artifact.versions.length - 1];
      const body =
        content.length <= NOTE_CONTENT
          ? `Here it is in full:\n\n<artifact id="${artifact.id}" version="${last.n}" type="${last.type}">\n${content}\n</artifact>`
          : `It's too long to include here (${content.length} characters), so ask the person to paste the parts you need before you change it.`;
      await queueNote(
        ref.sessionId,
        `Told ${agentName()} you edited "${last.title}" (v${last.n})`,
        `The person edited your kept artifact "${last.title}" (id ${artifact.id}) in Resonant and saved it as v${last.n}, now the latest version. Build on this version if you make another one. ${body}`,
        `artifact:${artifact.id}`,
      );
      res.json({ artifact });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/sessions/:id/notes", requireAuth, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!isSessionId(id)) return void res.status(404).json({ error: "Unknown session" });
      res.json({ notes: (await pendingNotes(id)).map((n) => ({ id: n.id, say: n.say, at: n.at })) });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/pins", requireAuth, async (_req, res, next) => {
    try {
      res.json({ pins: await listPins() });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/pins", requireAuth, async (req, res, next) => {
    try {
      const pin = cleanPin(req.body);
      if (!pin) return void res.status(400).json({ error: "That can't be pinned." });
      res.json({ pins: await addPin(pin) });
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/pins", requireAuth, async (req, res, next) => {
    try {
      const key = req.query.key;
      if (typeof key !== "string") return void res.status(400).json({ error: "Which pin?" });
      res.json({ pins: await removePin(key) });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/pinned/file", requireAuth, async (req, res, next) => {
    try {
      const full = await pinnedPath(req, res);
      if (!full) return;
      const file = await readForPanel(full, path.basename(full));
      if (file) res.json(file);
      else res.status(400).json({ error: "Not a file" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") res.status(404).json({ error: "That file isn't there any more." });
      else next(err);
    }
  });

  app.get("/api/pinned/raw", requireAuth, async (req, res, next) => {
    try {
      const full = await pinnedPath(req, res);
      if (full) sendImage(res, full);
    } catch (err) {
      next(err);
    }
  });
}

function artifactParams(req: Request, res: Response): { sessionId: string; id: string } | null {
  const sessionId = String(req.params.sessionId);
  const id = String(req.params.id);
  if (!isSessionId(sessionId) || !ARTIFACT_ID.test(id)) {
    res.status(404).json({ error: "Unknown artifact" });
    return null;
  }
  return { sessionId, id };
}

/** ?path= when it's a pinned file; pinning is what lets the panel read it from any session. */
async function pinnedPath(req: Request, res: Response): Promise<string | null> {
  const p = req.query.path;
  if (typeof p !== "string" || !path.isAbsolute(p)) {
    res.status(400).json({ error: "Which file?" });
    return null;
  }
  const pins = await listPins();
  if (!pins.some((x) => x.kind === "file" && fileKey(x.path) === fileKey(p))) {
    res.status(403).json({ error: "That file isn't pinned." });
    return null;
  }
  try {
    await fs.promises.access(p);
  } catch {
    res.status(404).json({ error: "That file isn't there any more." });
    return null;
  }
  return p;
}
