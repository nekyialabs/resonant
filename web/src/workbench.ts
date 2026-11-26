import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { ArtifactVersion, Transcript } from "./transcript";

// What the conversation needs from the side panel: the session's kept artifacts and a
// way to open one as a tab. SessionView provides it; artifact cards and the panel use it.

export const ARTIFACT_TAB = "artifact:";

export interface Workbench {
  sessionId: string;
  cwd: string | null;
  artifacts: Map<string, ArtifactVersion[]>;
  /** Artifact tabs open in the side panel, in the order they were opened. */
  openTabs: string[];
  /** The version each open artifact tab shows; absent means the newest. */
  pinned: Record<string, number>;
  openArtifact: (id: string, version?: number) => void;
  closeArtifact: (id: string) => void;
  pinVersion: (id: string, version: number | null) => void;
  /** Opens a built-in tab, such as "diff" or "files". */
  openPanel: (panel: string) => void;
}

const Ctx = createContext<Workbench | null>(null);
export const WorkbenchProvider = Ctx.Provider;
export const useWorkbench = () => useContext(Ctx);

export function useWorkbenchState(
  sessionId: string,
  cwd: string | null,
  transcript: Transcript,
  version: number,
  panel: string | null,
  onPanel: (p: string | null) => void,
): Workbench {
  const artifacts = useMemo(() => transcript.artifacts(), [transcript, version]);
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [pinned, setPinned] = useState<Record<string, number>>({});

  const openArtifact = useCallback(
    (id: string, v?: number) => {
      setOpenTabs((tabs) => (tabs.includes(id) ? tabs : [...tabs, id]));
      setPinned((p) => {
        const next = { ...p };
        if (v) next[id] = v;
        else delete next[id];
        return next;
      });
      onPanel(ARTIFACT_TAB + id);
    },
    [onPanel],
  );
  const closeArtifact = useCallback(
    (id: string) => {
      setOpenTabs((tabs) => tabs.filter((t) => t !== id));
      if (panel === ARTIFACT_TAB + id) onPanel("diff");
    },
    [panel, onPanel],
  );
  const pinVersion = useCallback((id: string, v: number | null) => {
    setPinned((p) => {
      const next = { ...p };
      if (v) next[id] = v;
      else delete next[id];
      return next;
    });
  }, []);

  return useMemo(
    () => ({ sessionId, cwd, artifacts, openTabs, pinned, openArtifact, closeArtifact, pinVersion, openPanel: onPanel }),
    [sessionId, cwd, artifacts, openTabs, pinned, openArtifact, closeArtifact, pinVersion, onPanel],
  );
}
