import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Tests never touch the real ~/.claude or data/ folder: each run gets a temp
// Claude config dir with made-up transcripts, and a temp data dir.
// Import this file before any server module, since config reads the env on load.
export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clod-test-"));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.DATA_DIR = path.join(tmp, "data");
process.env.APP_PASSWORD = "test-password";

export const SESSION_A = "11111111-1111-4111-8111-111111111111";
export const SESSION_B = "22222222-2222-4222-8222-222222222222";

let counter = 0;
const uid = () => `u-${++counter}`;

export function assistant(id: string, model: string, usage: object, text = "", at = "2026-11-26T10:00:00Z") {
  return {
    type: "assistant",
    uuid: uid(),
    timestamp: at,
    message: { id, model, role: "assistant", content: text ? [{ type: "text", text }] : [], usage },
  };
}

export function user(text: string, extra: object = {}) {
  return {
    type: "user",
    uuid: uid(),
    timestamp: "2026-11-26T09:59:00Z",
    cwd: "C:\\work\\demo",
    message: { role: "user", content: text },
    ...extra,
  };
}

const toJsonl = (entries: object[]) => entries.map((e) => JSON.stringify(e) + "\n").join("");

export function writeSession(project: string, sessionId: string, entries: object[]): string {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", project);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(file, toJsonl(entries));
  return file;
}

export function writeSubagent(project: string, sessionId: string, name: string, entries: object[]): void {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR!, "projects", project, sessionId, "subagents");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.jsonl`), toJsonl(entries));
}
