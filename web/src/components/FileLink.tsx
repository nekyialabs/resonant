import { createContext, useContext, type MouseEvent, type ReactNode } from "react";
import { FileCode2 } from "lucide-react";
import { fileLabel, isAbsolutePath, panelPath, type FileRef } from "../filePaths";
import { workbenchApi } from "../workbenchApi";

// A file path in a reply, as a small chip that opens the file (T3 Code's file chips, in Hearth).
// Click: the Files tab at that line. Ctrl or Cmd+click: the editor on that computer.
// Only the conversation turns these on; Markdown in the side panel stays as written.

export interface FileLinks {
  sessionId: string;
  cwd: string | null;
  openFile: (path: string, line?: number) => void;
  /** A short dim line when the editor won't open. */
  notice?: (text: string) => void;
}

const Ctx = createContext<FileLinks | null>(null);
export const FileLinksProvider = Ctx.Provider;
export const useFileLinks = () => useContext(Ctx);

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd" : "Ctrl";

function fullPath(path: string, cwd: string | null): string | null {
  if (isAbsolutePath(path)) return path;
  if (!cwd) return null;
  const sep = cwd.includes("\\") ? "\\" : "/";
  return cwd.replace(/[\\/]+$/, "") + sep + path.replace(/^\.\//, "").replace(/[\\/]/g, sep);
}

export function FileChip({ file, children }: { file: FileRef; children?: ReactNode }) {
  const links = useFileLinks();
  const label = fileLabel(file);
  if (!links) return children ? <>{children}</> : <code>{file.path + (file.line ? `:${file.line}` : "")}</code>;
  const where = panelPath(file, links.cwd);
  const open = (e: MouseEvent) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const full = fullPath(file.path, links.cwd);
      if (full) workbenchApi.open(links.sessionId, full, file.line).catch((err) => links.notice?.(err.message));
      return;
    }
    links.openFile(where, file.line);
  };
  const shown = `${where}${file.line ? `:${file.line}` : ""}`;
  return (
    <button
      type="button"
      className={children ? "file-link" : "file-chip"}
      onClick={open}
      title={`${shown}\nClick to open in Files · ${MOD}+click to open in your editor`}
    >
      <FileCode2 size={12} strokeWidth={1.75} aria-hidden="true" />
      <span className="file-chip-name">{children ?? label}</span>
    </button>
  );
}
