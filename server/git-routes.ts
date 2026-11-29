import fs from "node:fs";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { requireAuth } from "./auth.js";
import { isSessionId, sessionInfo } from "./sessions.js";
import { dropNote, pendingNotes, queueNote } from "./library.js";
import { agentName } from "./clod-settings.js";
import { fileKey, sessionChanges } from "./changes.js";
import { query } from "./sdk.js";
import { sessionEnv } from "./runner.js";
import { commit, createPullRequest, draftMaterial, forgetGh, gitChanges, GitError, gitStatus, pull, push, repoRoot, stampOf } from "./git.js";

// Git from the page (git.ts does the work). index.ts calls registerGit(app).
//
//   GET  /api/sessions/:id/git                     where the branch stands, what isn't committed, the PR
//   GET  /api/sessions/:id/git/changes?source=     uncommitted | branch: each file, before and now
//   POST /api/sessions/:id/git/draft {kind,files}  Claude writes a commit message or pull request
//   POST /api/sessions/:id/git/commit {files, message, newBranch?}
//   POST /api/sessions/:id/git/push
//   POST /api/sessions/:id/git/pull
//   POST /api/sessions/:id/git/pr {title, body, base?, draft?}
//   POST /api/sessions/:id/revert-part {path, stamp, text, lines}   put back one part of a file
//
// After a commit, push or pull request, Claude is told with the next message, as with a revert.

export function registerGit(app: Express): void {
  app.get("/api/sessions/:id/git", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd) => {
      if (req.query.fresh === "1") forgetGh();
      res.json(await gitStatus(cwd, { fresh: req.query.fresh === "1" }));
    }),
  );

  app.get("/api/sessions/:id/git/changes", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd) => {
      const source = req.query.source === "branch" ? "branch" : "uncommitted";
      res.json(await gitChanges(cwd, source));
    }),
  );

  app.post("/api/sessions/:id/git/draft", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd, id) => {
      const kind = req.body?.kind === "pr" ? "pr" : "commit";
      const files = Array.isArray(req.body?.files) ? req.body.files.filter((f: unknown): f is string => typeof f === "string") : undefined;
      const material = await draftMaterial(cwd, kind, files);
      const info = await sessionInfo(id).catch(() => undefined);
      const title = info?.customTitle || info?.summary || "";
      res.json(await draft(kind, material.text, material.root, title));
    }),
  );

  app.post("/api/sessions/:id/git/commit", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd, id) => {
      const files = Array.isArray(req.body?.files) ? req.body.files.filter((f: unknown): f is string => typeof f === "string") : [];
      const message = typeof req.body?.message === "string" ? req.body.message : "";
      const newBranch = typeof req.body?.newBranch === "string" && req.body.newBranch.trim() ? req.body.newBranch : undefined;
      const done = await commit(cwd, { files, message, newBranch });
      const subject = message.trim().split("\n")[0];
      await queueNote(
        id,
        `Told ${agentName()} you committed ${done.files} ${done.files === 1 ? "file" : "files"}`,
        `The person committed ${done.files} ${done.files === 1 ? "file" : "files"} from Resonant${newBranch ? ` on a new branch, ${done.branch}` : done.branch ? ` on ${done.branch}` : ""}: ${done.sha} "${subject}". Check git status before you commit anything yourself.`,
        "git:commit",
      );
      res.json({ ok: true, ...done });
    }),
  );

  app.post("/api/sessions/:id/git/push", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd, id) => {
      const done = await push(cwd);
      await queueNote(id, `Told ${agentName()} you pushed ${done.branch}`, `The person pushed ${done.branch} to ${done.upstream} from Resonant.`, "git:push");
      res.json({ ok: true, ...done });
    }),
  );

  app.post("/api/sessions/:id/git/pull", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd, id) => {
      const done = await pull(cwd);
      await queueNote(id, `Told ${agentName()} you pulled ${done.branch}`, `The person pulled the latest ${done.branch} from Resonant, so files may have changed. Read them again before you change them.`, "git:pull");
      res.json({ ok: true, ...done });
    }),
  );

  app.post("/api/sessions/:id/git/pr", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd, id) => {
      const b = req.body ?? {};
      const pr = await createPullRequest(cwd, {
        title: typeof b.title === "string" ? b.title : "",
        body: typeof b.body === "string" ? b.body : "",
        base: typeof b.base === "string" ? b.base : undefined,
        draft: b.draft === true,
      });
      await queueNote(id, `Told ${agentName()} you opened a pull request`, `The person opened a pull request from Resonant: ${pr.url}`, "git:pr");
      res.json({ ok: true, pr });
    }),
  );

  // One part (a hunk) of a file put back as it was. The page works out the file's new text from
  // the diff it shows; this checks the file hasn't changed since and writes it.
  app.post("/api/sessions/:id/revert-part", requireAuth, (req, res) =>
    withFolder(req, res, async (cwd, id) => {
      const file = req.body?.path;
      const text = req.body?.text;
      const stamp = req.body?.stamp;
      if (typeof file !== "string" || !path.isAbsolute(file) || typeof text !== "string") throw new GitError("Which file?");
      const root = (await repoRoot(cwd)) ?? cwd;
      const inside = isInside(path.resolve(cwd), path.resolve(file)) || isInside(path.resolve(root), path.resolve(file));
      if (!inside && !(await sessionChanges(id)).some((c) => fileKey(c.path) === fileKey(file))) throw new GitError("That file isn't part of this session.", 403);
      const now = await stampOf(file);
      if (now !== (typeof stamp === "string" ? stamp : null)) throw new GitError("The file changed since this diff was shown. Look again before reverting.", 409);
      let out = text;
      const current = now ? await fs.promises.readFile(file, "utf8") : "";
      if (current.includes("\r\n") && !out.includes("\r")) out = out.replace(/\n/g, "\r\n");
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, out, "utf8");
      const lines = typeof req.body?.lines === "string" ? req.body.lines.slice(0, 40) : "";
      const shown = isInside(path.resolve(cwd), path.resolve(file)) ? path.relative(cwd, file).split(path.sep).join("/") : file;
      const key = `revert-part:${fileKey(file)}`;
      if (req.body?.undo === true) {
        // Undo straight after: if Claude wasn't told yet, it needn't be.
        if ((await pendingNotes(id)).some((n) => n.key === key)) await dropNote(id, key);
        else await queueNote(id, `Told ${agentName()} you undid a revert in ${shown}`, `The person undid their revert in ${file}, so it's back as you left it. Read it again before you change it.`, key);
        res.json({ ok: true, stamp: await stampOf(file) });
        return;
      }
      await queueNote(
        id,
        `Told ${agentName()} you reverted part of ${shown}`,
        `The person put back ${lines === "the whole file" ? "" : "one part of "}${file} in Resonant's Diff tab${lines && lines !== "the whole file" ? ` (${lines})` : ""}, so ${lines === "the whole file" ? "your changes to it are" : "that change of yours is"} gone. Read the file again before you change it.`,
        key,
      );
      res.json({ ok: true, stamp: await stampOf(file) });
    }),
  );
}

async function withFolder(req: Request, res: Response, work: (cwd: string, id: string) => Promise<void>) {
  const id = String(req.params.id);
  if (!isSessionId(id)) {
    res.status(404).json({ error: "Unknown session" });
    return;
  }
  try {
    const info = await sessionInfo(id);
    if (!info?.cwd) {
      res.status(404).json({ error: "This session has no folder" });
      return;
    }
    await work(info.cwd, id);
  } catch (err) {
    if (err instanceof GitError) res.status(err.status).json({ error: err.message });
    else {
      console.error("[git]", err);
      res.status(500).json({ error: err instanceof Error ? err.message : "Something went wrong" });
    }
  }
}

function isInside(root: string, full: string) {
  const r = fileKey(root).replace(/\/+$/, "") + "/";
  return fileKey(full).startsWith(r);
}

// ---- Claude drafts the words ----

const DRAFT_MS = 60_000;

const ASK = {
  commit:
    "Write a git commit message for the changes below. First line: a short summary in the imperative, under 72 characters, matching the style of the repository's recent subjects. Then, if the change needs it, a blank line and a few plain lines on what changed and why. Reply with the message only: no quotes, no code fences, no preamble.",
  pr: "Write a GitHub pull request for the branch below. First line: the title, under 72 characters. Then a blank line and a short Markdown body: a summary paragraph, then a few bullet points of what changed. Reply with the title and body only: no quotes, no code fences, no preamble.",
};

/** A commit message or pull request, written by Claude (a small, quick model) from the diff. */
export async function draft(kind: "commit" | "pr", material: string, cwd: string, sessionTitle: string): Promise<{ title: string; body: string; byClaude: boolean }> {
  const prompt = `${ASK[kind]}${sessionTitle ? `\n\nThe work session was called: ${sessionTitle}` : ""}\n\n${material}`;
  let text = "";
  const q = query({
    prompt,
    options: {
      cwd,
      model: process.env.RESONANT_DRAFT_MODEL || "haiku",
      tools: [],
      maxTurns: 1,
      persistSession: false,
      settingSources: [],
      systemPrompt: "You write clear, plain git commit messages and pull request descriptions. Never mention that you are an AI.",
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
            const t = (m.message.content as any[]).filter((b) => b?.type === "text").map((b) => b.text).join("");
            if (t) text = t;
          }
          if (m.type === "result") break;
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("took too long")), DRAFT_MS);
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
  const clean = text.replace(/^```[a-z]*\n?|\n?```$/g, "").trim();
  if (!clean) return { title: "", body: "", byClaude: false };
  const [first, ...rest] = clean.split("\n");
  return { title: first.replace(/^(title|subject):\s*/i, "").replace(/^#+\s*/, "").trim().slice(0, 200), body: rest.join("\n").trim(), byClaude: true };
}
