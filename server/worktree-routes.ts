import fs from "node:fs";
import path from "node:path";
import type { Express, Response } from "express";
import { requireAuth } from "./auth.js";
import { isSessionId, sessionInfo } from "./sessions.js";
import { queueNote } from "./library.js";
import { agentName } from "./clod-settings.js";
import { fileKey } from "./changes.js";
import { getSessionMessages, listSessions, query } from "./sdk.js";
import { sessionEnv, type Runner } from "./runner.js";
import { GitError } from "./git.js";
import { listWorktrees, mergeBack, nameFromPrompt, recordFor, removeWorktree, slugify, tryChanges, tryGroup, worktreeState, type TryFile, type WorktreeState } from "./worktrees.js";
import type { SessionStatus } from "./protocol.js";

// Worktrees from the page (worktrees.ts does the git). index.ts calls registerWorktrees(app).
//
//   GET  /api/sessions/:id/worktree                 the session's worktree, if it's in one, and how many the repo has
//   POST /api/sessions/:id/worktree/merge           bring its commits into the branch it came from
//   GET  /api/worktrees?cwd=dir                     every worktree of that folder's repository, with its sessions
//   POST /api/worktrees/remove {path, force?}       remove one (its branch too, when merged)
//   GET  /api/worktrees/tries/:group                the tries started from one prompt, side by side
//   POST /api/worktrees/tries/:group/keep {path}    keep one try, remove the others
//
// Starting sessions in new worktrees goes through the WebSocket "start" message (hub.ts).

interface Deps {
  runners: () => Runner[];
}

export interface WorktreeSession {
  sessionId: string;
  title: string;
  status: SessionStatus | null;
  lastModified: number;
}

export function registerWorktrees(app: Express, deps: Deps): void {
  const sessionsIn = (dir: string) => sessionsInFolder(dir, deps.runners());

  app.get("/api/sessions/:id/worktree", requireAuth, (req, res) =>
    handle(res, async () => {
      const cwd = await folderOf(String(req.params.id), deps.runners());
      const rec = recordFor(cwd);
      const tag = rec ?? (/[\\/]\.claude[\\/]worktrees[\\/]/.test(cwd) ? true : null);
      if (!tag) {
        // An ordinary folder: say whether its repository has worktrees, for the Git card's list.
        const all = fs.existsSync(cwd) ? await listWorktrees(cwd).catch(() => null) : null;
        return res.json({ worktree: null, count: all?.worktrees.length ?? 0 });
      }
      const st = await worktreeState(cwd, rec);
      const all = await listWorktrees(st.main).catch(() => null);
      res.json({ worktree: st, count: all?.worktrees.length ?? 1, tries: rec?.try ? tryGroup(rec.try.group).length : 0 });
    }),
  );

  app.post("/api/sessions/:id/worktree/merge", requireAuth, (req, res) =>
    handle(res, async () => {
      const id = String(req.params.id);
      const cwd = await folderOf(id, deps.runners());
      const done = await mergeBack(cwd);
      await queueNote(
        id,
        `Told ${agentName()} you merged ${done.branch} into ${done.base}`,
        `The person merged this worktree's branch, ${done.branch}, into ${done.base} from Resonant (${done.commits} ${done.commits === 1 ? "commit" : "commits"}, ${done.how === "fast-forward" ? "a fast-forward" : "a merge commit"}${done.into ? ` in ${done.into}` : ""}).`,
        "worktree:merge",
      );
      res.json({ ok: true, ...done });
    }),
  );

  app.get("/api/worktrees", requireAuth, (req, res) =>
    handle(res, async () => {
      const cwd = typeof req.query.cwd === "string" ? req.query.cwd : "";
      if (!cwd || !path.isAbsolute(cwd) || !fs.existsSync(cwd)) throw new GitError("Which folder?", 400);
      const { main, worktrees } = await listWorktrees(cwd);
      const withSessions = await Promise.all(worktrees.map(async (w) => ({ ...w, sessions: await sessionsIn(w.path) })));
      res.json({ main, worktrees: withSessions });
    }),
  );

  app.post("/api/worktrees/remove", requireAuth, (req, res) =>
    handle(res, async () => {
      const dir = await knownWorktree(req.body?.path);
      await stopIdleRunners(dir, deps.runners());
      const done = await removeWorktree(dir, { force: req.body?.force === true });
      res.json({ ok: true, ...done });
    }),
  );

  app.get("/api/worktrees/tries/:group", requireAuth, (req, res) =>
    handle(res, async () => {
      const list = tryGroup(String(req.params.group));
      if (!list.length) throw new GitError("Those tries are gone: their worktrees were removed.", 404);
      const tries = await Promise.all(
        list.map(async (rec) => {
          const sessions = await sessionsIn(rec.path);
          const s = sessions[0] ?? null;
          const [state, changes, reply] = await Promise.all([worktreeState(rec.path, rec), tryChanges(rec), s ? lastReply(s.sessionId, rec.path) : Promise.resolve("")]);
          return { ...state, session: s, changes, reply };
        }),
      );
      res.json({ group: String(req.params.group), prompt: list[0].prompt ?? "", main: list[0].main, base: list[0].base, tries });
    }),
  );

  app.post("/api/worktrees/tries/:group/keep", requireAuth, (req, res) =>
    handle(res, async () => {
      const list = tryGroup(String(req.params.group));
      const keep = typeof req.body?.path === "string" ? fileKey(req.body.path) : "";
      if (!list.some((r) => fileKey(r.path) === keep)) throw new GitError("That try isn't one of these.", 404);
      const others = list.filter((r) => fileKey(r.path) !== keep);
      const busy = deps.runners().filter((r) => r.status !== "idle" && others.some((o) => fileKey(o.path) === fileKey(r.cwd)));
      if (busy.length) throw new GitError(`${others.length === 1 ? "The other try is" : "Another try is"} still working. Stop it first, or wait for it to finish.`, 409);
      const removed = [];
      for (const o of others) {
        await stopIdleRunners(o.path, deps.runners());
        removed.push(await removeWorktree(o.path, { force: true }));
      }
      res.json({ ok: true, removed });
    }),
  );
}

async function handle(res: Response, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (err) {
    if (err instanceof GitError) res.status(err.status).json({ error: err.message });
    else {
      console.error("[worktrees]", err);
      res.status(500).json({ error: err instanceof Error ? err.message : "Something went wrong" });
    }
  }
}

/** The session's folder: from Claude Code's record, or from the running session before it has one. */
async function folderOf(id: string, runners: Runner[]): Promise<string> {
  if (!isSessionId(id)) throw new GitError("Unknown session", 404);
  const live = runners.find((r) => r.sessionId === id);
  if (live) return live.cwd;
  const info = await sessionInfo(id).catch(() => undefined);
  if (!info?.cwd) throw new GitError("This session has no folder", 404);
  return info.cwd;
}

/** Only worktrees git knows (or Resonant made) can be removed: never an arbitrary folder. */
async function knownWorktree(p: unknown): Promise<string> {
  if (typeof p !== "string" || !path.isAbsolute(p)) throw new GitError("Which worktree?", 400);
  const dir = path.resolve(p);
  if (recordFor(dir)) return dir;
  const parent = fs.existsSync(dir) ? dir : path.dirname(dir);
  const { worktrees } = await listWorktrees(parent).catch(() => ({ worktrees: [] as WorktreeState[] }));
  if (!worktrees.some((w) => fileKey(w.path) === fileKey(dir))) throw new GitError("That folder isn't a worktree of this repository.", 404);
  return dir;
}

/** A session working in the folder blocks removing it; one sitting idle is closed first. */
async function stopIdleRunners(dir: string, runners: Runner[]) {
  const here = runners.filter((r) => fileKey(r.cwd) === fileKey(dir));
  if (here.some((r) => r.status !== "idle")) throw new GitError(`${agentName()} is working in this worktree. Stop it first, or wait for it to finish.`, 409);
  for (const r of here) {
    r.close();
    await r.closed;
  }
}

export async function sessionsInFolder(dir: string, runners: Runner[]): Promise<WorktreeSession[]> {
  const k = fileKey(dir);
  const out = new Map<string, WorktreeSession>();
  for (const r of runners) {
    if (r.sessionId && fileKey(r.cwd) === k) out.set(r.sessionId, { sessionId: r.sessionId, title: "", status: r.status, lastModified: Date.now() });
  }
  const infos = await listSessions({ dir, limit: 50, includeProgrammatic: true }).catch(() => []);
  for (const i of infos) {
    if (!i.cwd || fileKey(i.cwd) !== k) continue;
    const live = out.get(i.sessionId);
    out.set(i.sessionId, {
      sessionId: i.sessionId,
      title: i.customTitle || i.summary || i.firstPrompt || "Untitled session",
      status: live?.status ?? null,
      lastModified: i.lastModified,
    });
  }
  return [...out.values()].sort((a, b) => b.lastModified - a.lastModified);
}

/** Claude's last words in a session, for the compare view. */
async function lastReply(sessionId: string, dir: string): Promise<string> {
  const msgs = await getSessionMessages(sessionId, { dir }).catch(() => []);
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i] as { type?: string; message?: { content?: unknown } };
    if (m.type !== "assistant" || !Array.isArray(m.message?.content)) continue;
    const text = (m.message.content as { type?: string; text?: string }[])
      .filter((b) => b?.type === "text" && b.text)
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (text) return text.length > 1500 ? `${text.slice(0, 1500)}…` : text;
  }
  return "";
}

// ---- Claude names the branch ----

const NAME_MS = 20_000;

/**
 * A short branch name for the work a message asks for, from a small quick model, or from the
 * message's first words when that takes too long or fails.
 */
export async function suggestName(prompt: string, cwd: string): Promise<{ name: string; byClaude: boolean }> {
  const fallback = nameFromPrompt(prompt);
  const ask = `Name a git branch for the work this message asks for. Reply with 2 to 5 lowercase words joined by hyphens, such as fix-login-redirect. No prefix, no quotes, nothing else.\n\nThe message:\n${prompt.slice(0, 4000)}`;
  let text = "";
  const q = query({
    prompt: ask,
    options: {
      cwd,
      model: process.env.RESONANT_DRAFT_MODEL || "haiku",
      tools: [],
      maxTurns: 1,
      persistSession: false,
      settingSources: [],
      systemPrompt: "You name git branches: short, lowercase, hyphenated, plain.",
      env: sessionEnv(),
      stderr: () => {},
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      (async () => {
        for await (const m of q) {
          if (m.type === "assistant") {
            const t = (m.message.content as { type?: string; text?: string }[]).filter((b) => b?.type === "text").map((b) => b.text).join("");
            if (t) text = t;
          }
          if (m.type === "result") break;
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("took too long")), NAME_MS);
      }),
    ]);
  } catch {
    text = "";
  } finally {
    clearTimeout(timer);
    try {
      q.close();
    } catch {
      // already closed
    }
  }
  const word = text.trim().split(/\s+/).find((w) => /[a-z0-9]/i.test(w)) ?? "";
  const name = word ? slugify(word.replace(/^[`'"]+|[`'".]+$/g, "")) : "";
  return name && name !== "work" ? { name, byClaude: true } : { name: fallback, byClaude: false };
}

export type { TryFile };
