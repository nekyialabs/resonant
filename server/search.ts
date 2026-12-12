import { listTranscripts, readJsonl, type TranscriptFile } from "./transcripts.js";

// Full-text search across every session transcript on this computer.
// It searches what you wrote and what Claude replied (text blocks only, not tool
// calls or their output), so results read like the conversation itself.
// Each file's text is kept in memory and re-read only when the file changes.

export interface SearchMessage {
  uuid: string | null;
  role: "user" | "assistant";
  timestamp: number | null;
  text: string;
}

interface IndexedSession {
  sessionId: string;
  project: string;
  cwd: string | null;
  mtimeMs: number;
  messages: SearchMessage[];
}

export interface SearchHit {
  uuid: string | null;
  role: "user" | "assistant";
  timestamp: number | null;
  /** Plain text around the first match. Render it as text, not HTML. */
  snippet: string;
}

export interface SearchResult {
  sessionId: string;
  project: string;
  cwd: string | null;
  lastModified: number;
  /** Messages in the session that contain every search term. */
  matchCount: number;
  hits: SearchHit[];
}

/** Pulls the searchable text out of one transcript line, or null for lines with none. */
export function messageFromEntry(entry: any): SearchMessage | null {
  if (entry?.type !== "user" && entry?.type !== "assistant") return null;
  if (entry.isSidechain || entry.isMeta) return null;
  const content = entry.message?.content;
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    text = content
      .filter((block: any) => block?.type === "text" && typeof block.text === "string")
      .map((block: any) => block.text)
      .join("\n");
  }
  // How full the context was (context.ts), the day in Keep (keep-note.ts) and Home gone stale (home-note.ts): for Claude, not something the person wrote.
  if (entry.type === "user") text = text.replace(/<(resonant|clod)-(context|keep|home)\b[^>]*>[\s\S]*?<\/\1-\2>\s*/g, "");
  text = text.trim();
  if (!text) return null;
  // Command wrappers and system reminders the CLI inserts aren't conversation.
  if (entry.type === "user" && /^<(command-|local-command-|system-reminder)/.test(text)) return null;
  return {
    uuid: typeof entry.uuid === "string" ? entry.uuid : null,
    role: entry.type,
    timestamp: Date.parse(entry.timestamp ?? "") || null,
    text,
  };
}

export function parseQuery(query: string): string[] {
  const terms: string[] = [];
  // "quoted phrases" stay together; everything else splits on spaces.
  for (const match of query.matchAll(/"([^"]+)"|(\S+)/g)) {
    const term = (match[1] ?? match[2] ?? "").trim().toLowerCase();
    if (term) terms.push(term);
  }
  return terms;
}

export function makeSnippet(text: string, term: string, radius = 80): string {
  const flat = text.replace(/\s+/g, " ");
  const at = flat.toLowerCase().indexOf(term);
  if (at < 0) return flat.slice(0, radius * 2) + (flat.length > radius * 2 ? "…" : "");
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + term.length + radius);
  return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}

/** Searches already-loaded sessions. Exported for tests. */
export function searchSessions(sessions: IndexedSession[], query: string, maxHitsPerSession = 3): SearchResult[] {
  const terms = parseQuery(query);
  if (terms.length === 0) return [];
  const results: SearchResult[] = [];
  for (const session of sessions) {
    let matchCount = 0;
    const hits: SearchHit[] = [];
    for (const message of session.messages) {
      const lower = message.text.toLowerCase();
      if (!terms.every((t) => lower.includes(t))) continue;
      matchCount += 1;
      if (hits.length < maxHitsPerSession) {
        hits.push({
          uuid: message.uuid,
          role: message.role,
          timestamp: message.timestamp,
          snippet: makeSnippet(message.text, terms[0]!),
        });
      }
    }
    if (matchCount > 0) {
      results.push({
        sessionId: session.sessionId,
        project: session.project,
        cwd: session.cwd,
        lastModified: session.mtimeMs,
        matchCount,
        hits,
      });
    }
  }
  return results.sort((a, b) => b.lastModified - a.lastModified);
}

const index = new Map<string, IndexedSession>();

async function load(transcript: TranscriptFile): Promise<IndexedSession> {
  const cached = index.get(transcript.file);
  if (cached && cached.mtimeMs === transcript.mtimeMs) return cached;
  const messages: SearchMessage[] = [];
  let cwd: string | null = null;
  await readJsonl(transcript.file, (entry) => {
    if (!cwd && typeof entry.cwd === "string") cwd = entry.cwd;
    const message = messageFromEntry(entry);
    if (message) messages.push(message);
  });
  const session: IndexedSession = {
    sessionId: transcript.sessionId,
    project: transcript.project,
    cwd,
    mtimeMs: transcript.mtimeMs,
    messages,
  };
  index.set(transcript.file, session);
  return session;
}

export interface SearchOptions {
  /** Most sessions to return. */
  limit?: number;
  /** Only search sessions whose folder (cwd) is this one. */
  cwd?: string;
}

export async function search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
  const transcripts = await listTranscripts();
  const live = new Set(transcripts.map((t) => t.file));
  for (const file of index.keys()) if (!live.has(file)) index.delete(file);
  const sessions: IndexedSession[] = [];
  for (const transcript of transcripts) sessions.push(await load(transcript));
  const wanted = options.cwd?.toLowerCase();
  const pool = wanted ? sessions.filter((s) => s.cwd?.toLowerCase() === wanted) : sessions;
  return searchSessions(pool, query).slice(0, options.limit ?? 50);
}
