import express, { type Express, type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { requireAuth } from "./auth.js";
import { config } from "./config.js";
import { HomeStore, Invalid, MAX_FILE_BYTES, NotFound, ROOMS, cleanCard, type By } from "./home.js";
import type { ElicitationAsk, McpServerInfo, PermissionRequest } from "./protocol.js";
import type { Runner } from "./runner.js";
import type { HearingStatus } from "./hearing.js";

// Home and Command. index.ts calls registerHome before its /api 404 handler.
//
//   GET    /api/home                      everything on the Home page
//   PATCH  /api/home/companion            { name } what Claude is called here
//   PATCH  /api/home/mantel               { orb, face, note, room, mood, thoughts } (you can tidy it too)
//   PATCH  /api/home/card                 { fields: { outfit: "…", … } }  null or "" clears
//   PUT    /api/home/card/selfie          raw picture body; DELETE removes it
//   GET    /api/home/card                 { card } your card, which is the same on every machine
//   PUT    /api/home/card/shared          { card } another machine's copy, merged in (card-sync.ts)
//   PUT    /api/home/card/files/:id       raw picture body: a shared selfie, kept under its id
//   PATCH  /api/home/card/orb             { orb?, face? } your own orb and face (yours alone: no tool sets them)
//   POST   /api/home/notes                { text?, audioId?, pictureId?, transcript? }
//   PATCH  /api/home/notes/:id            { pinned?: boolean, kept?: boolean } pin or take down; keep for good or let go
//   DELETE /api/home/notes/:id            for good, wall or earlier (a pinned note is taken down first)
//   POST   /api/home/files                raw audio or picture body (?name=), up to 10 MB → { file }
//   GET    /api/home/files/:id            the file
//   GET    /api/home/rooms/:room          the picture behind the orb for that room, from data/rooms/
//   POST   /api/home/countdowns           { label, date }; DELETE /api/home/countdowns/:id
//   DELETE /api/home/made/:id | /api/home/circling/:id | /api/home/pins/:id
//   GET    /api/command                   approvals, questions and MCP sign-ins waiting in every
//                                         running session, plan limits seen, and Claude's cards

export interface CommandDeps {
  runners: () => Runner[];
  limits: () => PlanLimit[];
  /** Whether Resonant can listen to audio on this machine (its built-in ears, or HEAR_MUSIC), once known. */
  hearing?: () => HearingStatus | null;
}

export interface PlanLimit {
  type: string;
  status: string;
  utilization: number | null;
  resetsAt: string | null;
  seenAt: string;
}

const YOU: By = { kind: "you" };

// Room pictures are the person's own (their home, a place they like), so none come with Resonant:
// each machine reads them from data/rooms/<room>.webp (or .jpg, .jpeg, .png, .avif). A room with
// no picture shows the mantel plain.
const ROOM_TYPES: Record<string, string> = { ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".avif": "image/avif" };

export function roomPicture(room: string, dir = path.join(config.dataDir, "rooms")): { file: string; mime: string } | null {
  if (!(ROOMS as readonly string[]).includes(room)) return null;
  for (const [ext, mime] of Object.entries(ROOM_TYPES)) {
    const file = path.join(dir, room + ext);
    if (fs.existsSync(file)) return { file, mime };
  }
  return null;
}

export function registerHome(app: Express, store: HomeStore, deps: CommandDeps): void {
  const handle =
    (fn: (req: Request, res: Response) => unknown | Promise<unknown>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err instanceof Invalid) res.status(400).json({ error: err.message });
        else if (err instanceof NotFound) res.status(404).json({ error: err.message });
        else next(err);
      }
    };
  const raw = express.raw({ type: () => true, limit: MAX_FILE_BYTES + 1024 });
  const body = (req: Request) => (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) ? (req.body as Record<string, unknown>) : {});

  app.get("/api/home", requireAuth, handle((_req, res) => res.json({ home: store.get() })));

  app.patch("/api/home/companion", requireAuth, handle((req, res) => {
    store.setCompanion(body(req).name);
    res.json({ home: store.get() });
  }));

  app.patch("/api/home/mantel", requireAuth, handle((req, res) => {
    const b = body(req);
    if (b.clear === true) store.clearMantel(YOU);
    else store.setMantel(b as never, YOU);
    res.json({ home: store.get() });
  }));

  app.patch("/api/home/card", requireAuth, handle((req, res) => {
    const fields = body(req).fields;
    if (!fields || typeof fields !== "object") throw new Invalid("Send fields.");
    store.setCard(fields as Record<string, string | null>, YOU);
    res.json({ home: store.get() });
  }));

  // Your card on every machine. A paired machine calls these with its key (card-sync.ts).
  app.get("/api/home/card", requireAuth, handle((_req, res) => res.json({ card: store.get().card })));

  app.put("/api/home/card/shared", requireAuth, handle((req, res) => {
    store.adoptCard(cleanCard(body(req).card));
    res.json({ card: store.get().card });
  }));

  app.put("/api/home/card/files/:id", requireAuth, raw, handle((req, res) => {
    const data = req.body as Buffer;
    store.saveFileAs({ id: String(req.params.id), name: String(req.query.name ?? "selfie"), mime: String(req.headers["content-type"] ?? ""), bytes: data.length }, data);
    res.status(204).end();
  }));

  app.put("/api/home/card/selfie", requireAuth, raw, handle((req, res) => {
    const file = store.saveFile(String(req.query.name ?? "selfie"), String(req.headers["content-type"] ?? ""), req.body as Buffer);
    if (!file.mime.startsWith("image/")) throw new Invalid("A selfie must be a picture.");
    store.setSelfie(file, YOU);
    res.json({ home: store.get() });
  }));

  app.patch("/api/home/card/orb", requireAuth, handle((req, res) => {
    const b = body(req);
    store.setYourOrb({ orb: b.orb as never, face: b.face as never }, YOU);
    res.json({ home: store.get() });
  }));

  app.delete("/api/home/card/selfie", requireAuth, handle((_req, res) => {
    store.setSelfie(null, YOU);
    res.json({ home: store.get() });
  }));

  // Audio or a picture for a note goes up first, then the note names it. Unused uploads are cleaned on start.
  app.post("/api/home/files", requireAuth, raw, handle((req, res) => {
    const file = store.saveFile(String(req.query.name ?? "file"), String(req.headers["content-type"] ?? ""), req.body as Buffer);
    pendingFiles.set(file.id, file);
    res.status(201).json({ file });
  }));

  app.get("/api/home/files/:id", requireAuth, handle((req, res) => {
    const id = String(req.params.id);
    const p = store.filePath(id);
    const info = store.fileInfo(id) ?? pendingFiles.get(id) ?? null;
    if (!p || !info) throw new NotFound("That file");
    res.setHeader("Content-Type", info.mime);
    res.setHeader("Content-Length", String(fs.statSync(p).size));
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    fs.createReadStream(p).pipe(res);
  }));

  app.get("/api/home/rooms/:room", requireAuth, handle((req, res) => {
    const pic = roomPicture(String(req.params.room));
    if (!pic) throw new NotFound("A picture for that room");
    res.setHeader("Content-Type", pic.mime);
    // Short, so a picture swapped in data/rooms/ shows within the hour.
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    fs.createReadStream(pic.file).pipe(res);
  }));

  app.post("/api/home/notes", requireAuth, handle((req, res) => {
    const b = body(req);
    const audioId = typeof b.audioId === "string" ? b.audioId : null;
    const audio = audioId ? (pendingFiles.get(audioId) ?? null) : null;
    if (audioId && !audio) throw new Invalid("That recording didn't upload. Try again.");
    if (audio && !audio.mime.startsWith("audio/")) throw new Invalid("Only audio can go on a note.");
    const pictureId = typeof b.pictureId === "string" ? b.pictureId : null;
    const picture = pictureId ? (pendingFiles.get(pictureId) ?? null) : null;
    if (pictureId && !picture) throw new Invalid("That picture didn't upload. Try again.");
    if (picture && !picture.mime.startsWith("image/")) throw new Invalid("Only a picture can go on a note as one.");
    const note = store.addNote({ from: "you", text: typeof b.text === "string" ? b.text : null, audio, picture, transcript: typeof b.transcript === "string" ? b.transcript : null });
    if (audioId) pendingFiles.delete(audioId);
    if (pictureId) pendingFiles.delete(pictureId);
    res.status(201).json({ note, home: store.get() });
  }));

  app.patch("/api/home/notes/:id", requireAuth, handle((req, res) => {
    const b = body(req);
    const id = String(req.params.id);
    if (typeof b.pinned !== "boolean" && typeof b.kept !== "boolean") throw new Invalid("Send pinned or kept.");
    if (b.pinned === true) store.pinNote(id, YOU);
    else if (b.pinned === false) store.unpinNote(id, YOU);
    if (typeof b.kept === "boolean") store.keepNote(id, b.kept, YOU);
    res.json({ home: store.get() });
  }));

  app.delete("/api/home/notes/:id", requireAuth, handle((req, res) => {
    store.removeNote(String(req.params.id));
    res.json({ home: store.get() });
  }));

  app.post("/api/home/countdowns", requireAuth, handle((req, res) => {
    const b = body(req);
    store.addCountdown(b.label, b.date);
    res.status(201).json({ home: store.get() });
  }));

  for (const [route, fn] of [
    ["countdowns", (id: string) => store.removeCountdown(id)],
    ["made", (id: string) => store.removeMade(id)],
    ["circling", (id: string) => store.removeCircling(id)],
    ["pins", (id: string) => store.unpin(id)],
  ] as const) {
    app.delete(`/api/home/${route}/:id`, requireAuth, handle((req, res) => {
      fn(String(req.params.id));
      res.json({ home: store.get() });
    }));
  }

  app.get("/api/command", requireAuth, handle((_req, res) => res.json(command(store, deps))));
}

/** Uploads not yet on a note, by id. A note claims one; the rest are just files on disk. */
const pendingFiles = new Map<string, import("./home.js").HomeFile>();

export interface CommandView {
  approvals: { sessionId: string; cwd: string; request: PermissionRequest }[];
  asks: { sessionId: string; cwd: string; ask: ElicitationAsk }[];
  signIns: { name: string; status: McpServerInfo["status"]; sessionId: string }[];
  /** Every MCP server the running sessions know, with its worst state. Empty with nothing running. */
  servers: { name: string; status: McpServerInfo["status"] }[];
  limits: PlanLimit[];
  hearing: HearingStatus | null;
  pins: ReturnType<HomeStore["get"]>["pins"];
}

export function command(store: HomeStore, deps: CommandDeps): CommandView {
  const runners = deps.runners().filter((r) => r.sessionId);
  const approvals = runners.flatMap((r) => [...r.permissions.values()].map((p) => ({ sessionId: r.sessionId!, cwd: r.cwd, request: p.request })));
  const asks = runners.flatMap((r) => r.openElicitations.map((ask) => ({ sessionId: r.sessionId!, cwd: r.cwd, ask })));
  // One line per MCP server that needs signing in again or failed, whichever session saw it.
  const seen = new Map<string, CommandView["signIns"][number]>();
  for (const r of runners)
    for (const m of r.mcp)
      if ((m.status === "needs-auth" || m.status === "failed") && !seen.has(m.name)) seen.set(m.name, { name: m.name, status: m.status, sessionId: r.sessionId! });
  const rank = (st: string) => (st === "failed" ? 3 : st === "needs-auth" ? 2 : st === "pending" ? 1 : st === "disabled" ? -1 : 0);
  const servers = new Map<string, CommandView["servers"][number]>();
  for (const r of runners)
    for (const m of r.mcp) {
      const had = servers.get(m.name);
      if (!had || rank(m.status) > rank(had.status)) servers.set(m.name, { name: m.name, status: m.status });
    }
  return {
    approvals,
    asks,
    signIns: [...seen.values()],
    servers: [...servers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    limits: deps.limits(),
    hearing: deps.hearing?.() ?? null,
    pins: store.get().pins,
  };
}

/** Plan limits Claude Code reports as sessions run (rate_limit_event), newest per window. */
export class PlanLimits {
  private readonly byType = new Map<string, PlanLimit>();

  observe(message: unknown): boolean {
    const m = message as { type?: string; rate_limit_info?: { status?: string; rateLimitType?: string; utilization?: number; resetsAt?: number } };
    if (m?.type !== "rate_limit_event" || !m.rate_limit_info) return false;
    const info = m.rate_limit_info;
    const type = info.rateLimitType ?? "five_hour";
    this.byType.set(type, {
      type,
      status: info.status ?? "allowed",
      utilization: typeof info.utilization === "number" ? info.utilization : null,
      resetsAt: typeof info.resetsAt === "number" ? new Date(info.resetsAt * (info.resetsAt < 1e12 ? 1000 : 1)).toISOString() : null,
      seenAt: new Date().toISOString(),
    });
    return true;
  }

  list(): PlanLimit[] {
    const t = Date.now();
    // A window that has reset is no longer news.
    return [...this.byType.values()].filter((l) => !l.resetsAt || Date.parse(l.resetsAt) > t);
  }
}
