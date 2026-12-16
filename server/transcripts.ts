import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Claude Code writes one JSONL transcript per session:
//   <config dir>/projects/<folder slug>/<session id>.jsonl
// with subagent transcripts beside it in <session id>/subagents/*.jsonl.
// These helpers find and read those files. Nothing here writes to them.

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

export function projectsDir(root = claudeConfigDir()): string {
  return path.join(root, "projects");
}

export interface TranscriptFile {
  sessionId: string;
  file: string;
  /** The project folder slug the file sits in. */
  project: string;
  mtimeMs: number;
  size: number;
}

/** Every top-level session transcript (subagent files excluded). */
export async function listTranscripts(dir = projectsDir()): Promise<TranscriptFile[]> {
  let projects: fs.Dirent[];
  try {
    projects = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: TranscriptFile[] = [];
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectPath = path.join(dir, project.name);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(projectPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const file = path.join(projectPath, entry.name);
      try {
        const stat = await fs.promises.stat(file);
        out.push({
          sessionId: entry.name.slice(0, -".jsonl".length),
          file,
          project: project.name,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
        });
      } catch {
        // deleted between readdir and stat
      }
    }
  }
  return out;
}

export async function findTranscript(sessionId: string, dir = projectsDir()): Promise<TranscriptFile | null> {
  let projects: fs.Dirent[];
  try {
    projects = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const file = path.join(dir, project.name, `${sessionId}.jsonl`);
    try {
      const stat = await fs.promises.stat(file);
      return { sessionId, file, project: project.name, mtimeMs: stat.mtimeMs, size: stat.size };
    } catch {
      // not in this folder
    }
  }
  return null;
}

/** Subagent transcripts that belong to a session, if any. */
export async function subagentFiles(transcript: TranscriptFile): Promise<string[]> {
  const dir = path.join(path.dirname(transcript.file), transcript.sessionId, "subagents");
  try {
    const names = await fs.promises.readdir(dir);
    return names.filter((n) => n.endsWith(".jsonl")).map((n) => path.join(dir, n));
  } catch {
    return [];
  }
}

/** Calls `onLine` with each parsed JSON line. Lines that aren't JSON are skipped. */
export async function readJsonl(file: string, onLine: (entry: any) => void): Promise<void> {
  // Read in pieces and split on the newline byte: much quicker than readline on a transcript of
  // hundreds of megabytes, and never one string bigger than V8 allows.
  const handle = await fs.promises.open(file, "r");
  try {
    const piece = Buffer.allocUnsafe(1 << 20);
    let carry: Buffer | null = null;
    const take = (line: Buffer) => {
      if (line.length === 0) return;
      let entry: unknown;
      try {
        entry = JSON.parse(line.toString("utf8"));
      } catch {
        return; // a half-written last line while Claude is still writing
      }
      if (entry && typeof entry === "object") onLine(entry);
    };
    for (;;) {
      const { bytesRead } = await handle.read(piece, 0, piece.length, null);
      if (bytesRead <= 0) break;
      const buf: Buffer = carry ? Buffer.concat([carry, piece.subarray(0, bytesRead)]) : piece.subarray(0, bytesRead);
      let start = 0;
      for (let nl = buf.indexOf(0x0a); nl !== -1; nl = buf.indexOf(0x0a, start)) {
        take(buf.subarray(start, nl));
        start = nl + 1;
      }
      carry = start < buf.length ? Buffer.from(buf.subarray(start)) : null;
    }
    if (carry) take(carry);
  } finally {
    await handle.close();
  }
}
