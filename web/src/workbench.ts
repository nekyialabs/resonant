import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactVersion, Transcript } from "./transcript";
import { pinKey, workbenchApi, type LibArtifact, type NewPin, type Pin } from "./workbenchApi";
import type { Attachment } from "../../server/protocol";

/**
 * Something the side panel puts in the message box. It shows as one chip (`label`, with
 * `thumb` as its picture) and goes to Claude as `attachment` plus `extra`.
 */
export interface ComposerItem {
  attachment: Attachment;
  extra?: Attachment[];
  label?: string;
  /** A data: URL. */
  thumb?: string;
  /** The chip's icon when there's no picture. */
  icon?: "element" | "error";
}

// What the conversation needs from the side panel: the session's kept artifacts, the
// library and pins, and ways to open things as tabs. SessionView provides it; artifact
// cards, message pins and the panel use it.
//
// An artifact tab's ref is its id for this session's artifacts, or "<session id>/<id>"
// for one opened from the library (ids never hold a "/").

export const ARTIFACT_TAB = "artifact:";
export const FILE_TAB = "file:";

export interface Workbench {
  sessionId: string;
  cwd: string | null;
  busy: boolean;
  /** This session's kept artifacts: the library's copy, or the transcript's until it loads. */
  artifacts: Map<string, ArtifactVersion[]>;
  /** Versions of any artifact by ref, this session's or another's once loaded. */
  versionsOf: (ref: string) => ArtifactVersion[] | undefined;
  /** Artifact tabs open in the side panel, in the order they were opened. */
  openTabs: string[];
  /** The version each open artifact tab shows; absent means the newest. */
  pinned: Record<string, number>;
  openArtifact: (ref: string, version?: number) => void;
  closeArtifact: (ref: string) => void;
  pinVersion: (ref: string, version: number | null) => void;
  /** Saves the person's own version; resolves to its number. */
  saveVersion: (ref: string, content: string) => Promise<number>;
  /** Keeps something Claude only showed, then opens it. */
  keepShown: (toolId: string) => Promise<void>;
  /** Keeps an .html, .svg or .md file as an artifact (a copy, with versions), then opens it. */
  keepFile: (path: string) => Promise<void>;
  /** Keep one of Claude's replies as a document, and open it. */
  keepReply: (uuid: string, text: string) => Promise<void>;
  /** The kept artifact a show call became, if the person kept it. */
  keptFrom: (toolId: string) => string | null;
  /** Opens a built-in tab, such as "diff" or "files". */
  openPanel: (panel: string) => void;
  /** Opens a file in the Files tab, at a line if given (a file path in a reply). */
  openFile: (path: string, line?: number) => void;
  /** The file the Files tab was last asked to show; `at` tells two asks for one file apart. */
  fileTarget: FileTarget | null;
  pins: Pin[];
  isPinned: (key: string) => boolean;
  togglePin: (pin: NewPin) => void;
  /** Turns a ref into the session and id it names. */
  refParts: (ref: string) => { sessionId: string; id: string };
  /** Sends a prompt as the person. False when it can't go now. */
  sendPrompt: (text: string) => boolean;
  /** Puts things in the message box (a picked element, a marked-up picture, the page's errors), for the person to send. */
  attach: (items: ComposerItem[]) => void;
  /** Scrolls the conversation to a message. */
  jumpTo: (uuid: string) => void;
  /** A dim line in the conversation. */
  notice: (text: string) => void;
}

export interface FileTarget {
  path: string;
  line?: number;
  at: number;
}

const Ctx = createContext<Workbench | null>(null);
export const WorkbenchProvider = Ctx.Provider;
export const useWorkbench = () => useContext(Ctx);

/** Library versions as the panel draws them. */
export function toVersions(a: LibArtifact): ArtifactVersion[] {
  return a.versions.map((v) => ({
    id: a.id,
    title: v.title,
    mode: "keep",
    type: v.type,
    content: v.content,
    language: v.language,
    toolId: v.toolId && v.from !== "show" ? v.toolId : `${v.by}:${a.sessionId}/${a.id}/${v.at}`,
    version: v.n,
    by: v.by,
    from: v.from,
    url: v.url,
  }));
}

interface Options {
  sessionId: string;
  cwd: string | null;
  transcript: Transcript;
  version: number;
  busy: boolean;
  panel: string | null;
  onPanel: (p: string | null) => void;
  sendPrompt: (text: string) => boolean;
  attach: (items: ComposerItem[]) => void;
  jumpTo: (uuid: string) => void;
  notice: (text: string) => void;
}

export function useWorkbenchState({ sessionId, cwd, transcript, version, busy, panel, onPanel, sendPrompt, attach, jumpTo, notice }: Options): Workbench {
  const fromTranscript = useMemo(() => transcript.artifacts(), [transcript, version]);
  // How many artifact calls the transcript holds, so the library copy is fetched again when one lands.
  const callCount = useMemo(() => transcript.artifactCalls(), [transcript, version]);
  const [stored, setStored] = useState<LibArtifact[] | null>(null);
  const [foreign, setForeign] = useState<Map<string, ArtifactVersion[]>>(new Map());
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [pinned, setPinned] = useState<Record<string, number>>({});
  const [pins, setPins] = useState<Pin[]>([]);
  const [tick, setTick] = useState(0);
  const [fileTarget, setFileTarget] = useState<FileTarget | null>(null);

  useEffect(() => {
    setStored(null);
    setOpenTabs([]);
    setPinned({});
    setFileTarget(null);
  }, [sessionId]);

  const openFile = useCallback(
    (path: string, line?: number) => {
      setFileTarget({ path, line, at: Date.now() });
      onPanel("files");
    },
    [onPanel],
  );

  // The library's copy, fetched when the session opens, a new artifact call lands or a turn ends.
  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    workbenchApi
      .artifacts(sessionId)
      .then((r) => !cancelled && setStored(r.artifacts))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sessionId, callCount, busy, tick]);

  useEffect(() => {
    let cancelled = false;
    workbenchApi
      .pins(sessionId)
      .then((r) => !cancelled && setPins(r.pins))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const artifacts = useMemo(() => {
    const out = new Map(fromTranscript);
    for (const a of stored ?? []) if (a.versions.length) out.set(a.id, toVersions(a));
    return out;
  }, [fromTranscript, stored]);

  const refParts = useCallback(
    (ref: string) => {
      const slash = ref.indexOf("/");
      return slash < 0 ? { sessionId, id: ref } : { sessionId: ref.slice(0, slash), id: ref.slice(slash + 1) };
    },
    [sessionId],
  );
  /** A ref for this session's artifacts is just the id. */
  const normal = useCallback((ref: string) => (ref.startsWith(`${sessionId}/`) ? ref.slice(sessionId.length + 1) : ref), [sessionId]);

  const versionsOf = useCallback((ref: string) => (ref.includes("/") ? foreign.get(ref) : artifacts.get(ref)), [artifacts, foreign]);

  // Another session's artifacts load when their tab opens: from the library, or a pin.
  const loading = useRef(new Set<string>());
  const loadForeign = useCallback(
    (ref: string, force = false) => {
      if (!ref.includes("/") || (!force && (foreign.has(ref) || loading.current.has(ref)))) return;
      loading.current.add(ref);
      const { sessionId: other, id } = refParts(ref);
      workbenchApi
        .artifact(sessionId, other, id)
        .then((r) => setForeign((m) => new Map(m).set(ref, toVersions(r.artifact))))
        .catch(() => setForeign((m) => new Map(m).set(ref, [])))
        .finally(() => loading.current.delete(ref));
    },
    [foreign, refParts, sessionId],
  );
  const pinnedRefs = useMemo(
    () => pins.filter((p): p is Extract<Pin, { kind: "artifact" }> => p.kind === "artifact").map((p) => normal(`${p.sessionId}/${p.id}`)),
    [pins, normal],
  );
  useEffect(() => {
    for (const ref of [...pinnedRefs, ...openTabs]) loadForeign(ref);
  }, [pinnedRefs, openTabs, loadForeign]);

  const openArtifact = useCallback(
    (raw: string, v?: number) => {
      const ref = normal(raw);
      setOpenTabs((tabs) => (tabs.includes(ref) ? tabs : [...tabs, ref]));
      setPinned((p) => {
        const next = { ...p };
        if (v) next[ref] = v;
        else delete next[ref];
        return next;
      });
      onPanel(ARTIFACT_TAB + ref);
    },
    [onPanel, normal],
  );
  const closeArtifact = useCallback(
    (ref: string) => {
      setOpenTabs((tabs) => tabs.filter((t) => t !== ref));
      if (panel === ARTIFACT_TAB + ref) onPanel("library");
    },
    [panel, onPanel],
  );
  const pinVersion = useCallback((ref: string, v: number | null) => {
    setPinned((p) => {
      const next = { ...p };
      if (v) next[ref] = v;
      else delete next[ref];
      return next;
    });
  }, []);

  const saveVersion = useCallback(
    async (ref: string, content: string) => {
      const { sessionId: owner, id } = refParts(ref);
      const r = await workbenchApi.saveVersion(sessionId, owner, id, content);
      if (owner === sessionId) setStored((list) => [...(list ?? []).filter((a) => a.id !== id), r.artifact]);
      else setForeign((m) => new Map(m).set(ref, toVersions(r.artifact)));
      pinVersion(ref, null);
      return r.artifact.versions.length;
    },
    [refParts, sessionId, pinVersion],
  );

  const keptFrom = useCallback(
    (toolId: string) => {
      for (const a of stored ?? []) if (a.versions.some((v) => v.toolId === toolId && v.from === "show")) return a.id;
      return null;
    },
    [stored],
  );

  const keepShown = useCallback(
    async (toolId: string) => {
      const r = await workbenchApi.promote(sessionId, toolId);
      setStored((list) => [...(list ?? []).filter((a) => a.id !== r.artifact.id), r.artifact]);
      setTick((n) => n + 1);
      openArtifact(r.artifact.id);
    },
    [sessionId, openArtifact],
  );

  const keepFile = useCallback(
    async (path: string) => {
      const r = await workbenchApi.keepFile(sessionId, path);
      setStored((list) => [...(list ?? []).filter((a) => a.id !== r.artifact.id), r.artifact]);
      setTick((n) => n + 1);
      openArtifact(r.artifact.id);
    },
    [sessionId, openArtifact],
  );

  const keepReply = useCallback(
    async (uuid: string, text: string) => {
      const r = await workbenchApi.keepReply(sessionId, uuid, text);
      setStored((list) => [...(list ?? []).filter((a) => a.id !== r.artifact.id), r.artifact]);
      setTick((n) => n + 1);
      openArtifact(r.artifact.id);
    },
    [sessionId, openArtifact],
  );

  const pinKeys = useMemo(() => new Set(pins.map((p) => p.key)), [pins]);
  const isPinned = useCallback((key: string) => pinKeys.has(key), [pinKeys]);
  const togglePin = useCallback(
    (pin: NewPin) => {
      const key = pinKey(pin);
      const on = pinKeys.has(key);
      // Show it at once; the server's answer settles it.
      setPins((list) => (on ? list.filter((p) => p.key !== key) : [...list, { ...pin, key, at: Date.now() } as Pin]));
      (on ? workbenchApi.unpin(sessionId, key) : workbenchApi.pin(sessionId, pin))
        .then((r) => setPins(r.pins))
        .catch(() => workbenchApi.pins(sessionId).then((r) => setPins(r.pins)).catch(() => {}));
    },
    [pinKeys, sessionId],
  );

  return useMemo(
    () => ({
      sessionId,
      cwd,
      busy,
      artifacts,
      versionsOf,
      openTabs,
      pinned,
      openArtifact,
      closeArtifact,
      pinVersion,
      saveVersion,
      keepShown,
      keepFile,
      keepReply,
      keptFrom,
      openPanel: onPanel,
      openFile,
      fileTarget,
      pins,
      isPinned,
      togglePin,
      refParts,
      sendPrompt,
      attach,
      jumpTo,
      notice,
    }),
    [sessionId, cwd, busy, artifacts, versionsOf, openTabs, pinned, openArtifact, closeArtifact, pinVersion, saveVersion, keepShown, keepFile, keepReply, keptFrom, onPanel, openFile, fileTarget, pins, isPinned, togglePin, refParts, sendPrompt, attach, jumpTo, notice],
  );
}
