import { query } from "./sdk.js";
import { sessionEnv } from "./runner.js";
import { extraPlugins } from "./mods.js";

// "/btw": a side question about the conversation that never becomes part of it.
//
// When the session is open here, Claude Code answers it in its own process (the SDK's
// side_question control request, what /btw does in the terminal): it sees the whole
// conversation, uses no tools, and nothing is written to the transcript. Otherwise Resonant asks a
// one-off copy of the conversation (resumed as a fork that is never saved), so the session's
// own file and any process running it elsewhere are left alone.

const ASIDE_MS = 90_000;
export const MAX_QUESTION = 4_000;

/** The live process's side_question. On the Query object since SDK 0.3, though its type doesn't list it yet. */
export type SideAsk = (question: string, opts?: { signal?: AbortSignal }) => Promise<{ response: string; synthetic?: boolean } | null>;

export function cleanQuestion(raw: unknown): string {
  const q = typeof raw === "string" ? raw.trim() : "";
  if (!q) throw new Error("Type a question after /btw.");
  if (q.length > MAX_QUESTION) throw new Error(`Keep a side question under ${MAX_QUESTION.toLocaleString("en-GB")} characters.`);
  return q;
}

/** Ask through the live process, with a time limit. */
export async function askLive(ask: SideAsk, question: string): Promise<string> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ASIDE_MS);
  try {
    const r = await ask(question, { signal: stop.signal });
    if (stop.signal.aborted) throw new Error("The side question took too long.");
    const text = r?.response?.trim();
    if (!text) throw new Error("Claude had no answer to that side question.");
    return text;
  } finally {
    clearTimeout(timer);
  }
}

const FRAME =
  "Below is an aside about the conversation so far. Answer it briefly from what you already know. Don't use tools and don't start any work: the answer is shown on its own and doesn't join the conversation.";

/** Ask a one-off, unsaved fork of a saved session (it isn't open here). */
export async function askSaved(sessionId: string, cwd: string, question: string, model?: string): Promise<string> {
  let text = "";
  let failed = "";
  const q = query({
    prompt: `${FRAME}\n\n${question}`,
    options: {
      cwd,
      resume: sessionId,
      forkSession: true,
      persistSession: false,
      tools: [],
      maxTurns: 1,
      model,
      systemPrompt: { type: "preset", preset: "claude_code" },
      settingSources: ["user", "project", "local"],
      plugins: extraPlugins(),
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
            const t = (m.message.content as { type?: string; text?: string }[]).filter((b) => b?.type === "text").map((b) => b.text ?? "").join("");
            if (t) text = t;
          }
          if (m.type === "result") {
            if (m.subtype !== "success" && !text) failed = "Claude couldn't answer that side question.";
            break;
          }
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The side question took too long.")), ASIDE_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    try {
      q.close();
    } catch {
      // already closed
    }
  }
  if (!text.trim()) throw new Error(failed || "Claude had no answer to that side question.");
  return text.trim();
}
