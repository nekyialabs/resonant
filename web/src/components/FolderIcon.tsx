import { useState } from "react";
import { Folder } from "lucide-react";
import { LOCAL, apiFor } from "../api";

// A project's own favicon when its folder has one, else a plain folder icon.

/** Folders known to have no icon, so the page doesn't ask again on every draw. */
const missing = new Set<string>();

export function FolderIcon({ cwd, machine = LOCAL, size = 16 }: { cwd: string | null; machine?: string; size?: number }) {
  const key = `${machine}\n${cwd ?? ""}`;
  const [failed, setFailed] = useState(() => missing.has(key));
  if (!cwd || failed || missing.has(key)) {
    return <Folder className="folder-ic" size={size} strokeWidth={1.75} aria-hidden="true" />;
  }
  return (
    <img
      className="folder-ic folder-fav"
      src={apiFor(machine).folderIconUrl(cwd)}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      onError={() => {
        missing.add(key);
        setFailed(true);
      }}
    />
  );
}
