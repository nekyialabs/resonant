import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { deviceKind } from "./mobile";
import { ArrowDown, Bot, Brain, ClipboardList, Clock, FileDiff, FileDown, Info, Palette, PanelRight, Puzzle, RefreshCw, Search, Server, ShieldCheck, Sparkles } from "lucide-react";
import { toast } from "./components/ui/toast";
import { useSessionActions } from "./sessionActions";
import { MODES } from "./components/ModePicker";
import { SessionTitle } from "./components/SessionTitle";
import { apiFor, newId, noteSessionMachine, type ContextInfo, type MessageReactions, type ServerMessage, type SessionSummary, type SessionUsage, Socket } from "./api";
import type { Backdrop, BackgroundTask, ModStatus, OutsideProcess, PermissionMode, PermissionRequest, QueuedMessage, SessionStatus, SlashCommandInfo, AgentTypeInfo } from "../../server/protocol";
import { ELSEWHERE_BLOCKED, ElsewhereBanner, HOME_BLOCKED, HomeSessionBanner, MaybeElsewhereNotice } from "./components/Elsewhere";
import { Transcript, type ReplyRef } from "./transcript";
import { earlierDone, earlierStart, markPainted } from "./perfMarks";
import { ChatActionsProvider, useSteadyChatActions, type ChatActions } from "./components/MessageActions";
import { SelectionReplyButton, useSelectionReply } from "./components/SelectionReply";
import { ContextChip } from "./components/ContextGauge";
import { JumpToTime } from "./components/JumpToTime";
import { Timeline } from "./components/Timeline";
import { Markdown } from "./components/Markdown";
import { DraftStore, StreamingReply } from "./components/StreamingReply";
import { LiveStore } from "./live";
import { LiveWork } from "./components/LiveWork";
import { BackgroundContext, BackgroundStrip } from "./components/BackgroundStrip";
import { useToolCalls } from "./toolCalls";
import { PanelRail, SidePanel, type PanelTab } from "./components/SidePanel";
import { AgentsPanel } from "./components/AgentsPanel";
import { MenuButton } from "./components/MenuButton";
import { FileLinksProvider } from "./components/FileLink";
import { StatusLabel, stateOf } from "./components/Status";
import { diffForTool } from "./components/DiffView";
import { Composer, type SendRequest } from "./components/Composer";
import { Asides, useAsides } from "./components/Aside";
import { newestUuid, placeFor, savePlace } from "./places";
import { ModStatusStrip, Toasts, toastFrom, useToasts } from "./components/Mods";
import { ModDialogs, ModDock, ModPlacedRow, ModWidgets, useModLayout, useModPlaced, useModsOpen } from "./components/ModPlaces";
import { placedShown } from "./components/modRoster";
import { ModBand, ModSites, useModSiteState } from "./components/modSites";
import { useModTheme } from "./modTheme";
import { UsageChip } from "./components/Usage";
import { useJumpTo } from "./jump";
import { folderName } from "./folders";
import { useSessionSettings } from "./components/ModelPicker";
import { DetailsCard } from "./components/DetailsCard";
import { useGitControls } from "./components/GitControls";
import { ElicitationCard, ToolsChip, ToolsSection, mcpProblems } from "./components/SessionTools";
import { ApprovalBanner, QuestionCard, type ApprovalExtras } from "./components/Approval";
import { toast as appToast } from "./components/ui/toast";
import type { ElicitationAsk, McpServerInfo } from "./api";
import { WorkbenchProvider, useWorkbenchState, type ComposerItem } from "./workbench";
import { HistorySkeleton } from "./components/ui/Skeleton";
import { Boundary } from "./components/ui/Boundary";
import { RestartNote, RetryLine } from "./components/RestartNote";
import { useAgentName } from "./agent";
import { RewindBand, RewindDialog, useRewind, type Restore } from "./components/Rewind";
import { AgentsProvider, PANEL_AGENT_EVENT, type AgentsContext } from "./agents";
import { useAgentTasks } from "./useAgentTasks";
import { FindRevealProvider, useFind } from "./components/FindBar";
import { isMac } from "./shortcuts";
import { sendDurable } from "./outbox";
import { readSessionCopy, saveSessionCopy } from "./copies";
import { AwayLine, CopyLine, Outgoing } from "./components/Outgoing";
import { isUnreachable } from "./httpError";
import { BackdropLayer, BackdropRow } from "./backdrop";

interface Props {
  sessionId: string;
  summary: SessionSummary | null;
  socket: Socket;
  connected: boolean;
  onForked: (newId: string) => void;
  panel: string | null;
  onPanel: (p: string | null) => void;
  onMenu: () => void;
  /** A message to scroll to, from a search hit. `at` changes on every click, so the same hit can be opened twice. */
  focus?: { uuid: string; at: number } | null;
  onOpenUsage: () => void;
  /** The machine's name, when more than one machine is paired. */
  machineName?: string;
  /** Bumped to start renaming from the palette, a row's sheet or F2. */
  renameRequest?: number;
  /** After a rename: refresh the session list. */
  onRenamed?: () => void;
}

export { folderName };

/** Away from the page this long, and the conversation is read again on return. */
const AWAY_RELOAD_MS = 60_000;

export function SessionView({ sessionId, summary, socket, connected, onForked, panel, onPanel, onMenu, focus, onOpenUsage, machineName, renameRequest, onRenamed }: Props) {
  const agent = useAgentName();
  // Each machine answers for its own sessions; the socket says which one this is.
  const api = useMemo(() => apiFor(socket.machine), [socket]);
  noteSessionMachine(sessionId, socket.machine);
  const transcript = useRef(new Transcript());
  const [version, rerender] = useReducer((n: number) => n + 1, 0);
  const [loading, setLoading] = useState(true);
  const [olderCount, setOlderCount] = useState(0);
  // "Show earlier": how many of this session's newest messages to read (the server's 300 until asked).
  const [more, setMore] = useState<{ sessionId: string; limit: number } | null>(null);
  const historyLimit = more?.sessionId === sessionId ? more.limit : undefined;
  const loadedTotal = useRef(0);
  // After "Show earlier": a message in view and how far down the view it was, to put back there.
  // restored: it's where you were last time (places.ts); when it isn't drawn, open at the bottom.
  const keepInView = useRef<{ uuid: string; top: number; ready?: boolean; restored?: boolean } | null>(null);
  /** After earlier messages load: the message to keep where it was while those around it settle. */
  const holdInView = useRef<{ uuid: string; top: number; until: number } | null>(null);
  // The session whose history is on the page: reading it again keeps it showing until the new copy is in.
  const shownFor = useRef<string | null>(null);
  const [status, setStatus] = useState<SessionStatus>(summary?.status ?? "idle");
  // The reply being written: its own small view draws it, so the conversation doesn't redraw per chunk.
  const draft = useRef(new DraftStore()).current;
  // The thought or tool call being written, growing live (LiveWork).
  const live = useRef(new LiveStore()).current;
  // Shells, Monitors and agents running in the background.
  const [background, setBackground] = useState<BackgroundTask[]>([]);
  const [backdrop, setBackdrop] = useState<Backdrop | null>(null);
  // How much of Claude's work shows in the conversation, on this device.
  const [toolCalls] = useToolCalls();
  const backgroundApi = useMemo(() => ({ socket, sessionId }), [socket, sessionId]);
  const [permissions, setPermissions] = useState<PermissionRequest[]>([]);
  const [error, setError] = useState("");
  // The machine didn't answer the last read (restarting, asleep, out of reach): said calmly, and
  // read again on a timer until it's back. How many tries so far sets the wait before the next.
  const [unanswered, setUnanswered] = useState(false);
  const tries = useRef(0);
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  // The mode the running session reports; a closed one uses the last pick.
  const [liveMode, setLiveMode] = useState<PermissionMode | null>(null);
  const [restore, setRestore] = useState<Restore | null>(null);
  const [fork, setFork] = useState(false);
  // Other apps running this session now, as the server last found them.
  const [elsewhere, setElsewhere] = useState<OutsideProcess[]>([]);
  const home = Boolean(summary?.home);
  const asides = useAsides(socket, sessionId);
  const [settings, setSettings] = useSessionSettings(sessionId);
  // Reactions on this session's messages, by uuid; the message the next send replies to.
  const [reactions, setReactions] = useState<Record<string, MessageReactions>>({});
  const [replyTo, setReplyTo] = useState<ReplyRef | null>(null);
  const [context, setContext] = useState<ContextInfo | null>(null);
  const [hideThinking, setHideThinking] = useThinkingHidden(sessionId);
  // Bumped to read the history again (after Regenerate, the file has the new branch).
  const [reloadKey, reload] = useReducer((n: number) => n + 1, 0);
  // The conversation shown is this device's copy (copies.ts) from then, since the machine can't be reached.
  const [fromCopy, setFromCopy] = useState<number | null>(null);
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const historyIn = useRef(false);
  /** Regenerate is under way: when its turn ends (or fails), read the history again. */
  const regenerating = useRef(false);
  const [jumpRequest, setJumpRequest] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Where the view was last pinned to the bottom: scrolling there is the page's own doing, not the reader's.
  const pinnedAt = useRef(-1);
  /** Follow the conversation down again from wherever the view is now. */
  const follow = () => {
    stick.current = true;
    pinnedAt.current = -1;
  };
  // Words selected in a message: a Reply button for just those words.
  const selReply = useSelectionReply(scroller);
  // Scrolled up from the bottom: show the "Latest" pill (polish #16).
  const [away, setAway] = useState(false);
  // Mods: status lines, toasts, and the "/" command list (null until it arrives).
  const [modStatus, setModStatus] = useState<ModStatus[]>([]);
  const [commands, setCommands] = useState<SlashCommandInfo[] | null>(null);
  const [agentTypes, setAgentTypes] = useState<AgentTypeInfo[]>([]);
  // The running session's MCP servers, and questions they asked (elicitations).
  const [mcp, setMcp] = useState<McpServerInfo[]>([]);
  const [asks, setAsks] = useState<ElicitationAsk[]>([]);
  const commandsAsked = useRef(false);
  const toasts = useToasts();
  // Panes mods opened: in the side panel's Mods section, as dialogs over the composer, or as
  // widget cards. A docked pane a mod opens or brings forward shows the Mods section (on wide
  // screens, where it doesn't cover the conversation). panel "mods": the Mods section alone.
  const [modsOpen, setModsOpen] = useModsOpen();
  const mods = useModLayout(socket, sessionId, Boolean(summary?.live), status === "idle" && !permissions.length, () => {
    setModsOpen(true);
    if (!panel && window.matchMedia("(min-width: 1101px)").matches) onPanel("mods");
  });
  const modsShown = mods.docked.length > 0 && (panel === "mods" || (panel !== null && modsOpen));
  const hideMods = () => {
    setModsOpen(false);
    if (panel === "mods") onPanel(null);
  };
  const toggleMods = () => {
    if (modsShown) return hideMods();
    setModsOpen(true);
    if (!panel) onPanel("mods");
  };
  useEffect(() => {
    if (panel === "mods" && mods.loaded && !mods.docked.length) onPanel(null);
  }, [panel, mods.loaded, mods.docked.length, onPanel]);
  const modPlaced = useModPlaced(socket, sessionId, Boolean(summary?.live));
  // Where else mods draw (the band above the composer, under tool rows), and a theme a mod set.
  const modSites = useModSiteState(socket, sessionId, Boolean(summary?.live));
  const modTheme = useModTheme(socket, sessionId, Boolean(summary?.live));
  // A message to scroll to from the side panel (a pinned reply), alongside search hits.
  const [panelFocus, setPanelFocus] = useState<{ uuid: string; at: number } | null>(null);
  const activeFocus = !panelFocus ? (focus ?? null) : !focus || panelFocus.at > focus.at ? panelFocus : focus;
  // A search hit or pin being opened wins over where you were last time.
  const focusNow = useRef(activeFocus);
  focusNow.current = activeFocus;
  const showEarlier = useCallback(
    (all = false) => {
      const el = scroller.current;
      const view = el?.getBoundingClientRect();
      const first = view && [...el!.querySelectorAll<HTMLElement>("[data-uuid]")].find((m) => m.getBoundingClientRect().bottom > view.top);
      keepInView.current = first && view ? { uuid: first.dataset.uuid!, top: first.getBoundingClientRect().top - view.top } : null;
      stick.current = false;
      earlierStart();
      const shown = loadedTotal.current - olderCount;
      setMore({ sessionId, limit: all ? loadedTotal.current : shown + 300 });
    },
    [sessionId, olderCount],
  );
  // A search hit further back than what's loaded: load the rest and look again.
  const jump = useJumpTo(scroller, stick, activeFocus, loading, olderCount, () => showEarlier(true));
  // Find in this conversation (Ctrl+F): over everything loaded, folded work included.
  const find = useFind({
    items: transcript.current.items,
    version,
    busy: status !== "idle",
    hideThinking,
    toolCalls,
    cwd: summary?.cwd ?? null,
    scroller,
    stick,
    olderCount,
    onLoadEarlier: () => showEarlier(true),
  });
  // "Edit from here": going back to before one of your messages (components/Rewind.tsx).
  const rewinds = useRewind({
    socket,
    sessionId,
    transcript,
    rerender,
    reload,
    afterTurn: () => (regenerating.current = true),
    onRestore: setRestore,
  });

  // Something other than Resonant changed it a few minutes ago: it may still be open in a terminal.
  const maybeElsewhere = Boolean(summary?.maybeOpenElsewhere && !summary.live && !home);
  // A copy is only offered while one of those notices shows, and never ticked by default:
  // ticking it is a choice to start a new session. Once neither notice shows, it's off again,
  // so a box that went away can't still send a copy.
  const copyOffered = maybeElsewhere || (elsewhere.length > 0 && !summary?.live && !home);
  useEffect(() => {
    if (!copyOffered) setFork(false);
  }, [copyOffered]);
  useEffect(() => setFork(false), [sessionId]);

  // Taken off the home list while open here: look again for another app holding it.
  const wasHome = useRef(home);
  useEffect(() => {
    if (wasHome.current && !home && connected) socket.send({ type: "check_elsewhere", sessionId });
    wasHome.current = home;
  }, [home, connected, socket, sessionId]);

  // Saved history first, then live updates.
  useEffect(() => {
    let cancelled = false;
    let retryTimer = 0;
    const same = shownFor.current === sessionId;
    const t = new Transcript();
    if (!same) {
      transcript.current = t;
      shownFor.current = null;
      draft.reset();
    }
    historyIn.current = false;
    setLoading(true);
    setModStatus([]);
    setCommands(null);
    setAgentTypes([]);
    setQueue([]);
    setLiveMode(null);
    commandsAsked.current = false;
    toasts.clear();
    api
      .reactions(sessionId)
      .then((r) => !cancelled && setReactions(r.reactions))
      .catch(() => !cancelled && setReactions({}));
    api
      .history(sessionId, historyLimit)
      .then((h) => {
        if (cancelled) return;
        // What Claude Code saved about each agent; first, so "reported back" lines land in place.
        t.setAgentFacts(h.agents ?? []);
        for (const m of h.messages) t.add(m, false);
        // Subagent work, from its own files: nests under the Agent call that started it.
        for (const m of h.subagents ?? []) t.add(m, false);
        t.flushAgentBacks();
        if (same) t.keepUnchanged(transcript.current);
        transcript.current = t;
        shownFor.current = sessionId;
        // Opening a session afresh: back where you were, unless something new came in since.
        if (!same && !keepInView.current && !focusNow.current) {
          const place = placeFor(sessionId, newestUuid(t.items));
          if (place) {
            keepInView.current = { uuid: place.uuid, top: place.top, restored: true };
            stick.current = false;
          }
        }
        if (keepInView.current) keepInView.current.ready = true;
        loadedTotal.current = h.total;
        setOlderCount(h.total - h.messages.length);
        historyIn.current = true;
        setLoading(false);
        setFromCopy(null);
        setUnanswered(false);
        tries.current = 0;
        rerender();
        socket.send({ type: "subscribe", sessionId });
        // A copy to read if the machine can't be reached next time.
        if (historyLimit === undefined) void saveSessionCopy(socket.machine, summaryRef.current, sessionId, h, agentRef.current);
      })
      .catch(async (err) => {
        if (cancelled) return;
        const down = isUnreachable(err);
        // The machine didn't answer: read this device's copy, if there is one, while it reconnects.
        if (!same && down) {
          const copy = await readSessionCopy(socket.machine, sessionId).catch(() => undefined);
          if (cancelled) return;
          if (copy) {
            const v = copy.value;
            t.setAgentFacts((v.agents ?? []) as Parameters<Transcript["setAgentFacts"]>[0]);
            for (const m of v.messages) t.add(m, false);
            for (const m of v.subagents ?? []) t.add(m, false);
            t.flushAgentBacks();
            transcript.current = t;
            shownFor.current = sessionId;
            loadedTotal.current = v.total;
            // Earlier messages need the machine: none are offered until it's back.
            setOlderCount(0);
            setFromCopy(copy.at);
            setError("");
            setLoading(false);
            rerender();
            tryAgainSoon();
            return;
          }
        }
        if (down) {
          // Not an error to show in red: the machine is coming back, and this tries again.
          setUnanswered(true);
          setLoading(false);
          if (same) {
            historyIn.current = true;
            socket.send({ type: "subscribe", sessionId });
          }
          tryAgainSoon();
          return;
        }
        setError(err.message);
        setLoading(false);
        keepInView.current = null;
        // Reading it again failed: what's showing stays, and so do live updates.
        if (same) {
          historyIn.current = true;
          socket.send({ type: "subscribe", sessionId });
        }
      });
    // Read again in a few seconds, waiting longer each time (up to half a minute).
    function tryAgainSoon() {
      const wait = Math.min(30_000, 3_000 * 2 ** tries.current++);
      retryTimer = window.setTimeout(() => !cancelled && reload(), wait);
    }
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      socket.send({ type: "unsubscribe", sessionId });
    };
    // draft is the same store for the life of this view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, socket, toasts.clear, reloadKey, historyLimit]);
  useEffect(() => {
    setReplyTo(null);
    setContext(null);
    setElsewhere([]);
    setBackground([]);
    setBackdrop(null);
    setUnanswered(false);
    tries.current = 0;
  }, [sessionId]);
  // The connection to the machine dropped (it restarted, or the network went): say so after a
  // moment, so a blip doesn't flash a line.
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (connected) return setLost(false);
    const t = window.setTimeout(() => setLost(true), 3_000);
    return () => window.clearTimeout(t);
  }, [connected]);

  // Moments the speed bench times (perfMarks.ts).
  useEffect(() => {
    if (connected) markPainted("clod:ready");
  }, [connected]);
  useEffect(() => {
    if (loading || !historyIn.current) return;
    markPainted("clod:messages");
    earlierDone();
  }, [loading]);
  // The server forgets subscriptions when the socket drops, and what ran while it was down
  // (a routine at night, with the phone asleep) never came over it: after reconnecting, read
  // the conversation again, which subscribes again too.
  const wasConnected = useRef(connected);
  useEffect(() => {
    if (connected && !wasConnected.current && !loading) reload();
    wasConnected.current = connected;
  }, [connected, loading]);
  // A device that slept may come back on a socket that looks open but missed everything:
  // back on the page after a minute or more away, read the conversation again too.
  useEffect(() => {
    let hiddenAt = 0;
    const onVisible = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > AWAY_RELOAD_MS) {
        hiddenAt = 0;
        reload();
      } else hiddenAt = 0;
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(
    () =>
      socket.on((msg: ServerMessage) => {
        if (msg.type === "session_started" && msg.forkedFrom === sessionId) return onForked(msg.sessionId);
        if (!("sessionId" in msg) || msg.sessionId !== sessionId) return;
        const t = transcript.current;
        switch (msg.type) {
          case "snapshot":
            setStatus(msg.status);
            setPermissions(msg.permissions);
            setModStatus(msg.modStatus ?? []);
            setQueue(msg.queue ?? []);
            setMcp(msg.mcp ?? []);
            setAsks(msg.elicitations ?? []);
            if (msg.mode) setLiveMode(msg.mode);
            if (msg.context) setContext(msg.context);
            setBackground(msg.background ?? []);
            for (const m of msg.messages) {
              if ((m as { type?: string })?.type === "tool_progress") t.progress(m);
              else t.add(m, true);
            }
            rerender();
            markPainted("clod:live");
            break;
          case "sdk": {
            // Before the saved history is in, a live message would land above the prompt it
            // answers; the snapshot that follows subscribing brings this turn's messages again.
            if (!historyIn.current) return;
            const m = msg.message as { type?: string; subtype?: string; parent_tool_use_id?: string | null; estimated_tokens?: number; event?: { type?: string; delta?: { type?: string; text?: string } } };
            if (m.type === "stream_event") {
              const ev = m.event;
              if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") draft.append(ev.delta.text ?? "");
              else if (ev?.type === "message_start") draft.reset();
              // A subagent's own blocks show under its row, once they're whole.
              if (!m.parent_tool_use_id) live.event(ev);
              return;
            }
            if (m.type === "system" && m.subtype === "thinking_tokens") return live.thinkingTokens(m.estimated_tokens ?? 0);
            // How long a tool has run: its row keeps its own clock, so nothing redraws here.
            if (m.type === "tool_progress") return void t.progress(m);
            if (m.type === "assistant" || m.type === "result") draft.reset();
            if (m.type === "assistant" && !m.parent_tool_use_id) live.finished(msg.message as { message?: { content?: unknown } });
            if (m.type === "result") live.reset();
            const toast = toastFrom(msg.message);
            if (toast) toasts.push(toast);
            if (t.add(msg.message, true)) rerender();
            break;
          }
          case "status":
            setStatus(msg.status);
            if (msg.status === "idle") (draft.reset(), live.reset());
            if (msg.status === "idle" && regenerating.current) {
              regenerating.current = false;
              reload();
            }
            break;
          case "context":
            setContext(msg.context);
            break;
          case "background":
            setBackground(msg.tasks);
            break;
          case "backdrop":
            setBackdrop(msg.backdrop);
            break;
          case "reactions":
            setReactions((r) => ({ ...r, [msg.uuid]: msg.reactions }));
            break;
          case "rewound":
            // Regenerate: the last turn goes; the same prompt comes back as the new turn starts.
            regenerating.current = true;
            if (t.dropLastTurn()) rerender();
            break;
          case "permission_request":
            setPermissions((p) => [...p.filter((x) => x.requestId !== msg.request.requestId), msg.request]);
            break;
          case "permission_resolved":
            setPermissions((p) => p.filter((x) => x.requestId !== msg.requestId));
            break;
          case "mod_status":
            setModStatus(msg.status);
            break;
          case "commands":
            setCommands(msg.commands);
            if (msg.agents) setAgentTypes(msg.agents);
            break;
          case "queue":
            setQueue(msg.items);
            break;
          case "mode":
            // Claude Code switched (a plan approved), another page picked one, or, for a
            // session not open here, the mode the machine kept for it.
            setLiveMode(msg.mode);
            setSettingsRef.current(msg.mode);
            break;
          case "elsewhere":
            setElsewhere(msg.processes);
            // The message that wasn't sent goes back in the box.
            if (msg.text) setRestore({ text: msg.text, at: Date.now() });
            if (msg.error) setError(msg.error);
            else if (msg.processes.length) setError("");
            break;
          case "error":
            setError(msg.message);
            if (regenerating.current) {
              regenerating.current = false;
              reload();
            }
            break;
          case "mcp_status":
            setMcp(msg.servers);
            break;
          case "tools_note":
            appToast({ kind: msg.ok ? "done" : "error", text: msg.text });
            break;
          case "elicitation":
            setAsks((a) => [...a.filter((x) => x.id !== msg.request.id), msg.request]);
            break;
          case "elicitation_resolved":
            setAsks((a) => a.filter((x) => x.id !== msg.id));
            break;
        }
      }),
    [socket, sessionId, onForked, toasts.push, draft, live],
  );

  // Replying to a message further up: while the keyboard comes up (and the box grows its
  // "Replying to" line), that message stays where you can see it.
  const replyInView = useRef<{ uuid: string; until: number } | null>(null);
  const keepReplyInView = () => {
    const el = scroller.current;
    const r = replyInView.current;
    if (!el || !r) return;
    if (Date.now() > r.until) {
      replyInView.current = null;
      return;
    }
    const m = el.querySelector<HTMLElement>(`[data-uuid="${CSS.escape(r.uuid)}"]`);
    if (!m) return;
    const box = el.getBoundingClientRect();
    const at = m.getBoundingClientRect();
    // Its end in view, but never its start pushed off the top.
    const below = at.bottom - (box.bottom - 12);
    if (below > 0) el.scrollTop += Math.min(below, Math.max(0, at.top - box.top - 12));
  };
  // Straight from the tap, so a phone opens its keyboard (iOS only does for a focus made in
  // the tap itself).
  const focusComposer = () => scroller.current?.closest(".convo")?.querySelector<HTMLTextAreaElement>(".composer-wrap .composer textarea")?.focus({ preventScroll: true });

  // Where you were, saved once scrolling stops (places.ts); at the bottom there's nothing to keep.
  const placeTimer = useRef(0);
  const notePlace = () => {
    window.clearTimeout(placeTimer.current);
    placeTimer.current = window.setTimeout(() => {
      const el = scroller.current;
      if (!el || !historyIn.current || shownFor.current !== sessionId || keepInView.current) return;
      if (stick.current) return savePlace(sessionId, null);
      const view = el.getBoundingClientRect();
      const first = [...el.querySelectorAll<HTMLElement>("[data-uuid]")].find((m) => m.getBoundingClientRect().bottom > view.top + 8);
      const last = newestUuid(transcript.current.items);
      if (first?.dataset.uuid && last) savePlace(sessionId, { uuid: first.dataset.uuid, top: Math.round(first.getBoundingClientRect().top - view.top), last, at: Date.now() });
    }, 500);
  };
  useEffect(() => () => window.clearTimeout(placeTimer.current), []);

  // Keep the view pinned to the bottom unless the reader scrolled up.
  const pinTo = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    pinnedAt.current = el.scrollTop;
  };
  // A scroll up whose scroll event hasn't come yet still lets go: a render in between
  // mustn't pull the view back down. (Content shrinking leaves it at the bottom, so it stays.)
  const stillPinned = (el: HTMLElement) => {
    if (pinnedAt.current >= 0 && el.scrollTop < pinnedAt.current - 2 && el.scrollHeight - el.scrollTop - el.clientHeight >= 80) stick.current = false;
    return stick.current;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    const keep = keepInView.current;
    if (el && keep?.ready) {
      keepInView.current = null;
      // The messages are drawn afresh: no fade-in for ones that were already there.
      const column = el.firstElementChild;
      column?.classList.add("settling");
      window.setTimeout(() => column?.classList.remove("settling"), 600);
      const m = el.querySelector<HTMLElement>(`[data-uuid="${CSS.escape(keep.uuid)}"]`);
      if (m) el.scrollTop += m.getBoundingClientRect().top - el.getBoundingClientRect().top - keep.top;
      // Messages just above it get their real height only once they're drawn, a frame later:
      // hold it in place a little longer (the size watcher below).
      if (m) holdInView.current = { uuid: keep.uuid, top: keep.top, until: Date.now() + 1000 };
      else if (keep.restored) follow();
    }
    if (el && stick.current && stillPinned(el)) pinTo(el);
  });
  // Also when the conversation grows without a render here: the streaming reply, a picture or code
  // colour arriving, or a message off screen getting its real height once it's drawn.
  useEffect(() => {
    const el = scroller.current;
    const column = el?.firstElementChild;
    if (!el || !column) return;
      const keep = new ResizeObserver(() => {
      const hold = holdInView.current;
      if (hold && Date.now() > hold.until) holdInView.current = null;
      if (stick.current && stillPinned(el)) pinTo(el);
      else if (holdInView.current) {
        const m = el.querySelector<HTMLElement>(`[data-uuid="${CSS.escape(hold!.uuid)}"]`);
        if (m) el.scrollTop += m.getBoundingClientRect().top - el.getBoundingClientRect().top - hold!.top;
      } else keepReplyInView();
    });
    keep.observe(column);
    // And when the view itself gets shorter: the phone's keyboard opening, or the box growing
    // a "Replying to" line. Otherwise the newest message slides under the box.
    keep.observe(el);
    return () => keep.disconnect();
  }, []);

  const busy = status !== "idle";
  const agentTasks = useAgentTasks({ sessionId, socket, api, transcript, rerender, busy });
  // The side panel's Agents tab, once the session has an agent; "Open in panel" picks one there.
  const [panelAgent, setPanelAgent] = useState<string | null>(null);
  useEffect(() => setPanelAgent(null), [sessionId]);
  useEffect(() => {
    const show = (e: Event) => {
      setPanelAgent((e as CustomEvent<string>).detail);
      onPanel("agents");
    };
    window.addEventListener(PANEL_AGENT_EVENT, show);
    return () => window.removeEventListener(PANEL_AGENT_EVENT, show);
  }, [onPanel]);
  const hasAgents = useMemo(() => transcript.current.agents().length > 0, [version, sessionId]);
  const agentWorking = agentTasks.tasks.filter((x) => x.status === "running").length;
  const panelTabs = useMemo<PanelTab[]>(
    () =>
      hasAgents
        ? [
            {
              id: "agents",
              label: "Agents",
              title: "Agents in this session",
              icon: Bot,
              count: agentWorking,
              render: () => <AgentsPanel transcript={transcript.current} version={version} cwd={cwd} picked={panelAgent} onPick={setPanelAgent} />,
            },
          ]
        : [],
    [hasAgents, agentWorking, version, summary?.cwd, panelAgent],
  );
  // The side panel sends prompts too (comments on a diff); `send` is defined further down.
  const sendFromPanel = useRef<(text: string) => boolean>(() => false);
  const sendPrompt = useCallback((text: string) => sendFromPanel.current(text), []);
  const jumpTo = useCallback((uuid: string) => setPanelFocus({ uuid, at: Date.now() }), []);
  // What the side panel puts in the message box (Preview's picked element, mark-up, errors).
  // Where the panel covers the conversation, it closes so the box shows.
  const [incoming, setIncoming] = useState<{ items: ComposerItem[]; at: number } | null>(null);
  const attach = useCallback(
    (items: ComposerItem[]) => {
      setIncoming({ items, at: Date.now() });
      if (window.matchMedia("(max-width: 1100px)").matches) onPanel(null);
    },
    [onPanel],
  );
  const notice = useCallback((note: string) => {
    transcript.current.notice(note);
    rerender();
  }, []);
  const workbench = useWorkbenchState({
    sessionId,
    cwd: summary?.cwd ?? null,
    transcript: transcript.current,
    version,
    busy,
    panel,
    onPanel,
    sendPrompt,
    attach,
    jumpTo,
    notice,
  });
  const [details, setDetails] = useState(false);
  const closeDetails = useCallback(() => setDetails(false), []);
  // The command palette's "MCP servers in this session" opens the details card.
  useEffect(() => {
    const open = () => setDetails(true);
    window.addEventListener("clod:session-tools", open);
    return () => window.removeEventListener("clod:session-tools", open);
  }, []);

  // Token use, refreshed when a turn ends.
  const [usage, setUsage] = useState<SessionUsage | null>(null);
  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    api
      .usage(sessionId)
      .then((r) => !cancelled && setUsage(r.usage))
      .catch(() => !cancelled && setUsage(null));
    api
      .context(sessionId)
      .then((r) => !cancelled && r.context && setContext(r.context))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, sessionId, busy]);

  // One short line for screen readers per event, never the token stream.
  const [announce, setAnnounceText] = useState("");
  // Clear first, so the same line ("Claude replied") is announced again next time.
  const setAnnounce = useCallback((text: string) => {
    setAnnounceText("");
    window.setTimeout(() => setAnnounceText(text), 50);
  }, []);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      setAnnounce(`${agent} replied`);
      // The reply settled: refresh this device's copy (copies.ts), once per reply, never per word.
      const timer = window.setTimeout(() => {
        api
          .history(sessionId, 200)
          .then((h) => saveSessionCopy(socket.machine, summaryRef.current, sessionId, h, agentRef.current))
          .catch(() => {});
      }, 1500);
      wasBusy.current = busy;
      return () => window.clearTimeout(timer);
    }
    wasBusy.current = busy;
  }, [busy, setAnnounce, agent, api, sessionId, socket.machine]);
  const firstPermission = permissions[0];
  useEffect(() => {
    if (firstPermission) setAnnounce(firstPermission.questions?.length ? `${agent} asks: ${firstPermission.questions[0].question}` : `Needs approval: ${firstPermission.toolName}`);
  }, [firstPermission, setAnnounce, agent]);
  const mode: PermissionMode = (summary?.live && liveMode) || settings.mode || "default";
  // The settings as they stand, for the socket handler (which a mode change from Claude Code reaches).
  const setSettingsRef = useRef<(m: PermissionMode) => void>(() => {});
  setSettingsRef.current = (m: PermissionMode) => {
    const want = m === "default" ? undefined : m;
    if (settings.mode !== want) setSettings({ ...settings, mode: want });
  };
  const changeMode = (m: PermissionMode) => {
    setSettingsRef.current(m);
    if (summary?.live) setLiveMode(m);
    // The machine keeps it too, open or not, so other pages and a restart don't lose it.
    socket.send({ type: "mode", sessionId, mode: m });
  };

  const send = (req: SendRequest) => {
    setError("");
    // Resonant answers these itself: in a terminal they open Claude Code's own screens.
    const bare = req.attachments.length ? "" : req.text.trim();
    if (summary?.live && (bare === "/mcp" || bare === "/reload-plugins" || bare === "/reload-skills")) {
      if (!connected) return false;
      if (bare === "/mcp") setDetails(true);
      else socket.send({ type: "reload_tools", sessionId });
      return true;
    }
    follow();
    // Through the outbox: saved on this device until the machine says it has it, so a reload or
    // a dropped connection can't lose it. Written offline, it goes when the machine is back.
    sendDurable(socket.machine, {
      type: "send",
      sessionId,
      text: req.text,
      fork: fork && copyOffered ? true : undefined,
      // The mode on screen, said outright: "Ask before acting" too, so nothing else fills it in.
      settings: { ...settings, mode },
      attachments: req.attachments.length ? req.attachments : undefined,
      when: req.when,
      id: req.when ? newId() : undefined,
      replyTo: req.replyTo,
      device: deviceKind(),
    }, { peaks: req.peaks });
    return true;
  };
  sendFromPanel.current = (prompt: string) => {
    if (!prompt.trim() || busy || !connected) return false;
    return send({ text: prompt, attachments: [] });
  };
  // The "/" list is asked for the first time the menu opens: for a session that isn't open
  // here, the server starts Claude Code briefly to read it.
  const wantCommands = useCallback(() => {
    if (commandsAsked.current) return;
    commandsAsked.current = true;
    socket.send({ type: "commands", sessionId });
  }, [socket, sessionId]);
  // Stop drops messages waiting for the turn to end; put them back in the box.
  const stop = () => {
    const waiting = queue.filter((q) => q.when === "queue" && q.text.trim());
    if (waiting.length) setRestore({ text: waiting.map((q) => q.text).join("\n\n"), at: Date.now() });
    socket.send({ type: "interrupt", sessionId });
  };

  const answer = (requestId: string, allow: boolean, next?: PermissionMode, extras?: ApprovalExtras) =>
    socket.send({ type: "permission", sessionId, requestId, allow, mode: next, ...extras });

  // Reactions, Reply, keeping a reply, Regenerate: what the conversation's messages offer.
  const regenerate = () => {
    setError("");
    follow();
    socket.send({ type: "regenerate", sessionId, settings: { ...settings, mode } });
  };
  const openElsewhere = elsewhere.length > 0 && !summary?.live && !home;
  const canRegenerate = connected && !busy && !home && !openElsewhere && !(summary?.maybeOpenElsewhere && !summary.live) && !rewinds.rewind;
  // Going back: not while Claude works, and never in a home session. Files need the session
  // here, so another app holding it is said in the dialog.
  const canRewind = connected && !busy && !home;
  const takeOver = (pids: number[]) => {
    setError("");
    socket.send({ type: "take_over", sessionId, pids, settings: { ...settings, mode } });
  };
  const chat = useSteadyChatActions({
    reactions,
    react: (uuid, emoji, on, text) => {
      // Shown at once; the server's answer (and any other page's change) settles it.
      setReactions((r) => {
        const mine = r[uuid]?.you ?? [];
        const you = on ? [...mine.filter((e) => e !== emoji), emoji] : mine.filter((e) => e !== emoji);
        return { ...r, [uuid]: { ...r[uuid], you } };
      });
      api
        .react(sessionId, uuid, emoji, on, text)
        .then((res) => setReactions((r) => ({ ...r, [uuid]: res.reactions })))
        .catch((err: Error) => setError(`Couldn't react: ${err.message}`));
    },
    reply: (ref) => {
      setReplyTo(ref);
      replyInView.current = { uuid: ref.uuid, until: Date.now() + 1500 };
      focusComposer();
    },
    jump: jumpTo,
    keep: (uuid, text) => {
      workbench
        .keepReply(uuid, text)
        .then(() => appToast({ kind: "done", text: "Kept. It's in the side panel." }))
        .catch((err: Error) => setError(`Couldn't keep it: ${err.message}`));
    },
    regenerate: canRegenerate ? regenerate : undefined,
    editFrom: canRewind ? rewinds.open : undefined,
    forkAt: connected && !busy && !home ? rewinds.forkAt : undefined,
  });

  // The new title shows at once; the list catches up when it refreshes.
  const [renamed, setRenamed] = useState<string | null>(null);
  useEffect(() => setRenamed(null), [summary?.title]);
  const rename = (title: string) =>
    api.rename(sessionId, title).then(
      (r) => {
        setRenamed(r.title);
        onRenamed?.();
      },
      (err: Error) => {
        setError(`Couldn't rename: ${err.message}`);
        throw err;
      },
    );

  // Export the whole conversation (read again from the saved history) as Markdown or a web page.
  const exportAs = useCallback(
    (format: "md" | "html") => {
      import("./exportFile")
        .then((m) => m.exportConversation({ api, sessionId, title: renamed ?? summary?.title ?? "Conversation", cwd: summary?.cwd ?? null, agent, format }))
        .then((name) => toast({ text: `Saved ${name}`, kind: "done" }))
        .catch((err) => toast({ text: `Couldn't export: ${err instanceof Error ? err.message : String(err)}`, kind: "error" }));
    },
    [api, sessionId, renamed, summary?.title, summary?.cwd, agent],
  );

  // The palette's session actions: pickers in the composer, the Mods section, permission modes.
  const [openPicker, setOpenPicker] = useState<{ which: "model" | "mode" } | null>(null);
  const later = (fn: () => void) => () => window.setTimeout(fn, 60);
  useSessionActions([
    { id: "pick-model", label: "Choose model and effort", keywords: "opus sonnet haiku thinking", Icon: Sparkles, run: later(() => setOpenPicker({ which: "model" })) },
    { id: "pick-mode", label: "Choose permission mode", keywords: "ask accept edits plan full access bypass", Icon: ShieldCheck, run: later(() => setOpenPicker({ which: "mode" })) },
    ...MODES.filter((x) => !x.risky && x.value !== mode).map((x) => ({
      id: `mode-${x.value}`,
      label: `Mode: ${x.label}`,
      keywords: "permission",
      Icon: x.icon,
      run: () => changeMode(x.value),
    })),
    ...(mods.docked.length > 0
      ? [{ id: "mods", label: modsShown ? "Hide the Mods section" : "Show the Mods section", keywords: "plugins panes", Icon: Puzzle, run: toggleMods }]
      : []),
    {
      id: "thinking",
      label: hideThinking ? `Show ${agent}'s thinking in this session` : `Hide ${agent}'s thinking in this session`,
      keywords: "reasoning eye",
      Icon: Brain,
      run: () => setHideThinking(!hideThinking),
    },
    { id: "find", label: "Find in this conversation", keywords: "search text word ctrl f", Icon: Search, run: later(find.openBar) },
    { id: "jump-time", label: "Jump to a date or time", keywords: "clock when scroll history", Icon: Clock, run: later(() => setJumpRequest(Date.now())) },
    { id: "export-md", label: "Export this conversation as Markdown", keywords: "download save share md file", Icon: FileDown, run: () => exportAs("md") },
    { id: "export-html", label: "Export this conversation as a web page", keywords: "download save share html file", Icon: FileDown, run: () => exportAs("html") },
    ...(canRegenerate && t0HasReply(transcript.current) ? [{ id: "regenerate", label: "Regenerate the last reply", keywords: "retry again redo", Icon: RefreshCw, run: regenerate }] : []),
  ]);

  const cwd = summary?.cwd ?? null;
  // File paths in replies open the Files tab (or the editor, with Ctrl).
  const fileLinks = useMemo(() => ({ sessionId, cwd, openFile: workbench.openFile, notice }), [sessionId, cwd, workbench.openFile, notice]);
  const t = transcript.current;
  const edits = t.edits();
  let added = 0;
  let removed = 0;
  for (const e of edits) {
    const d = diffForTool(e.name, e.input);
    added += d.added;
    removed += d.removed;
  }
  const state = stateOf(status === "idle" ? null : status, Boolean(summary?.live));
  const fileCount = new Set(edits.map((e) => String(e.input.file_path ?? e.input.notebook_path ?? ""))).size;
  const branch = summary?.gitBranch && summary.gitBranch !== "HEAD" ? summary.gitBranch : null;
  const pending = permissions[0];
  // Git from the page: the branch chip (wide screens) and the Git card, commit and PR dialogs.
  const git = useGitControls({ sessionId, refreshKey: `${edits.length}:${busy}`, branch, machineName, onPanel, inWorktree: Boolean(summary?.worktree && !summary.worktree.gone) });
  // What the phone header's details button flags with a dot, since the chip saying it is hidden there.
  const attention = headerAttention(mcp);

  return (
    <Providers workbench={workbench} mods={modSites} chat={chat} agents={agentTasks.ctx} background={backgroundApi}>
      <main className={backdrop ? "convo has-backdrop" : "convo"}>
        <BackdropLayer sessionId={sessionId} backdrop={backdrop} />
        <header className="topbar">
          <MenuButton onClick={onMenu} />
          <div className="heading">
            <SessionTitle title={renamed ?? summary?.title ?? "Session"} onRename={summary ? rename : undefined} editRequest={renameRequest} />
            <div className="heading-path" title={cwd ?? undefined}>
              {/* On a phone whose move it is sits here, under the title, so the title keeps the room. */}
              {state && <StatusLabel state={state} className="heading-status" />}
              {machineName && (
                <span className="heading-machine" title={`Runs on ${machineName}`}>
                  <Server size={11} strokeWidth={1.75} aria-hidden="true" />
                  {machineName}
                </span>
              )}
              {/* Long paths keep their end visible: the folder name matters more than the root. */}
              {cwd && <span className="heading-dir">{`\u200e${cwd}\u200e`}</span>}
              {git.chip && <span className="heading-branch">{git.chip}</span>}
            </div>
          </div>
          {state && <StatusLabel state={state} className="top-status" />}
          {context && <ContextChip context={context} onCompact={summary?.live && !busy && connected ? () => send({ text: "/compact", attachments: [] }) : undefined} />}
          {usage && usage.messages > 0 && <UsageChip usage={usage} onOpenTotals={onOpenUsage} />}
          {summary?.live && <ToolsChip servers={mcp} onOpen={() => setDetails(!details)} />}
          <div className="top-tools">
            <button
              className="btn icon sm muted find-toggle"
              aria-pressed={find.open}
              aria-label="Find in this conversation"
              data-tip={`Find in this conversation (${isMac ? "⌘" : "Ctrl+"}F)`}
              onClick={find.open ? find.close : find.openBar}
            >
              <Search size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <JumpToTime items={t.items} onJump={jumpTo} openRequest={jumpRequest} />
            <button
              className="btn icon sm muted thinking-toggle"
              aria-pressed={!hideThinking}
              aria-label={hideThinking ? `Show ${agent}'s thinking` : `Hide ${agent}'s thinking`}
              data-tip={hideThinking ? `Show ${agent}'s thinking` : `Hide ${agent}'s thinking`}
              onClick={() => setHideThinking(!hideThinking)}
            >
              <Brain size={16} strokeWidth={1.75} aria-hidden="true" className={hideThinking ? "off" : ""} />
            </button>
            {modTheme.theme && (
              <button
                className="btn icon sm muted theme-btn"
                aria-pressed={modTheme.on}
                aria-label={`${modTheme.theme.label} theme from ${modTheme.theme.plugin || "a mod"}`}
                title={
                  modTheme.on
                    ? "Back to Resonant's own theme"
                    : `Use the ${modTheme.theme.label} theme from ${modTheme.theme.plugin || "a mod"}`
                }
                onClick={() => modTheme.setOn(!modTheme.on)}
              >
                <Palette size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
            <button
              className="btn icon sm muted details-btn"
              data-details-toggle
              aria-pressed={details}
              aria-label={attention ? `Session details: ${attention.why}` : "Session details"}
              title="Session details"
              onClick={() => setDetails(!details)}
            >
              <Info size={16} strokeWidth={1.75} aria-hidden="true" />
              {/* Phones only: the chips that would say this are tucked into the details sheet. */}
              {attention && <span className={`attn-dot ${attention.tone}`} aria-hidden="true" />}
            </button>
            {mods.docked.length > 0 && (
              <button className="btn xs muted mods-btn" aria-pressed={modsShown} title={modsShown ? "Hide the Mods section" : "Show the Mods section"} onClick={toggleMods}>
                <Puzzle size={14} strokeWidth={1.75} aria-hidden="true" />
                Mods · {mods.docked.length}
              </button>
            )}
            {edits.length > 0 && (
              <button className="btn xs muted diff-btn" aria-pressed={panel === "diff"} title="Changes in this session" onClick={() => onPanel(panel === "diff" ? null : "diff")}>
                <FileDiff size={14} strokeWidth={1.75} aria-hidden="true" />
                <span className="add-n">+{added}</span>
                <span className="del-n">−{removed}</span>
              </button>
            )}
            <button
              className="btn icon sm muted"
              aria-pressed={Boolean(panel)}
              aria-label={panel ? "Close side panel" : "Open side panel"}
              title={panel ? "Close side panel" : "Open side panel"}
              onClick={() => onPanel(panel ? null : "diff")}
            >
              <PanelRight size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </header>
        {git.host}
        {find.bar}
        {details && (
          <DetailsCard
            sessionId={sessionId}
            cwd={cwd}
            branch={git.status?.branch ?? branch}
            onGit={git.status ? () => (closeDetails(), git.openCard()) : undefined}
            gitNote={git.status ? gitNote(git.status) : undefined}
            inWorktree={Boolean(summary?.worktree && !summary.worktree.gone)}
            added={added}
            removed={removed}
            files={fileCount}
            items={t.items}
            context={context}
            onJumpTime={() => setJumpRequest(Date.now())}
            onFind={find.openBar}
            thinkingHidden={hideThinking}
            onToggleThinking={() => setHideThinking(!hideThinking)}
            usage={usage}
            onOpenUsage={onOpenUsage}
            mods={mods.docked.length > 0 ? { count: mods.docked.length, shown: modsShown, onToggle: toggleMods } : null}
            theme={modTheme.theme ? { label: modTheme.theme.label, on: modTheme.on, onToggle: () => modTheme.setOn(!modTheme.on) } : null}
            onExport={exportAs}
            backdrop={<BackdropRow sessionId={sessionId} backdrop={backdrop} onChange={setBackdrop} />}
            onClose={closeDetails}
            tools={
              <ToolsSection
                sessionId={sessionId}
                servers={mcp}
                live={Boolean(summary?.live)}
                busy={busy}
                send={(m) => socket.send(m)}
                onSettings={() => {
                  closeDetails();
                  window.dispatchEvent(new CustomEvent("clod:settings", { detail: { section: "mcp", machine: socket.machine } }));
                }}
              />
            }
          />
        )}

        <FileLinksProvider value={fileLinks}>
        <div
          className="scroll"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            // The page pinning the view (the reply grew again before this event came) keeps it pinned;
            // only scrolling up from there lets go.
            const pinned = stick.current && pinnedAt.current >= 0 && el.scrollTop >= pinnedAt.current - 2;
            stick.current = pinned || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 240);
            notePlace();
          }}
        >
          <div className="column">
            {/* One message that can't be drawn mustn't take the composer with it. */}
            <Boundary where="the conversation" resetKey={version}>
            {loading && !t.items.length && <HistorySkeleton />}
            {olderCount > 0 && (
              <button type="button" className="history-more" onClick={() => showEarlier()} disabled={loading}>
                {loading && historyLimit ? "Loading earlier messages…" : `Show ${Math.min(olderCount, 300)} earlier ${olderCount === 1 ? "message" : "messages"}`}
                {olderCount > 300 && <span className="history-more-of"> of {olderCount}</span>}
              </button>
            )}
            {jump.missed && <p className="history-note">{jump.missed}</p>}
            <FindRevealProvider value={find.reveal}>
            <Timeline
              hideThinking={hideThinking}
              toolCalls={toolCalls}
              background={background}
              onToBackground={(toolUseId) => socket.send({ type: "to_background", sessionId, toolUseId })}
              items={t.items}
              busy={busy}
              cwd={cwd}
              latestTodoId={t.latestTodoId}
              permissions={permissions}
              onPermission={answer}
              onOpenDiff={() => onPanel("diff")}
              focusUuid={jump.uuid}
              currentModel={t.latestModel}
              placed={placedShown(modPlaced, (uuid) => t.anchors.get(uuid)).map((row) => ({
                key: `placed:${row.requestId}`,
                anchor: row.anchor,
                node: <ModPlacedRow row={row} />,
              }))}
            />
            </FindRevealProvider>
            <LiveWork live={live} cwd={cwd} hideThinking={hideThinking} quiet={toolCalls === "final"} />
            <StreamingReply draft={draft} busy={busy} waiting={permissions.length > 0} />
            <RetryLine socket={socket} sessionId={sessionId} />
            <RestartNote socket={socket} sessionId={sessionId} />
            <Outgoing machine={socket.machine} sessionId={sessionId} connected={connected} onEdit={(text, files) => setRestore({ text, files, at: Date.now() })} />
            </Boundary>
          </div>
        </div>
        </FileLinksProvider>

        <div className="sr-only" aria-live="polite">
          {announce}
        </div>

        <div className="composer-wrap">
          {selReply.picked ? (
            <SelectionReplyButton picked={selReply.picked} pressing={selReply.pressing} agent={agent} onReply={chat.reply} onGone={selReply.clear} />
          ) : away && (
            <button
              type="button"
              className="jump-latest"
              onClick={() => {
                follow();
                scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
              }}
            >
              <ArrowDown size={14} strokeWidth={2} aria-hidden="true" />
              {busy ? "Latest, still working" : "Latest"}
            </button>
          )}
          {summary?.live && <ModBand />}
          {summary?.live && <ModDialogs layout={mods} />}
          {summary?.live && <ModWidgets layout={mods} />}
          {fromCopy !== null && <CopyLine at={fromCopy} connected={connected} />}
          {fromCopy === null && (unanswered || lost) && <AwayLine who={machineName || "Resonant"} />}
          {error && <p className="banner error">{error}</p>}

          {home && <HomeSessionBanner agent={agent} />}
          {openElsewhere && (
            <ElsewhereBanner
              processes={elsewhere}
              fork={fork}
              onFork={setFork}
              onCheck={() => socket.send({ type: "check_elsewhere", sessionId })}
              onTakeOver={takeOver}
              onMarkHome={() =>
                void apiFor(socket.machine)
                  .setHomeSession(sessionId, true)
                  .catch((err: Error) => setError(err.message))
              }
              connected={connected}
            />
          )}
          {maybeElsewhere && !openElsewhere && <MaybeElsewhereNotice copy={fork} onCopy={setFork} />}

          {rewinds.rewind && !pending && !asks[0] && (
            <RewindBand rewind={rewinds.rewind} onUndo={rewinds.undo} onOpen={(id) => onForked(id)} />
          )}
          {rewinds.ask && <RewindDialog ask={rewinds.ask} preview={rewinds.preview} going={rewinds.going} onCancel={rewinds.cancel} onGo={rewinds.go} />}

          {asks[0] && (
            <ElicitationCard
              key={asks[0].id}
              ask={asks[0]}
              onAnswer={(action, content) => socket.send({ type: "elicitation", sessionId, id: asks[0].id, action, content })}
            />
          )}
          {pending && pending.toolName === "ExitPlanMode" ? (
            <div className="banner approval-banner plan-banner">
              <span className="what">
                <ClipboardList size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>The plan is ready. Start building?</span>
              </span>
              {typeof pending.input.plan === "string" && pending.input.plan.trim() && (
                <div className="plan-text a-prose">
                  <Markdown text={pending.input.plan} />
                </div>
              )}
              <span className="acts">
                <button className="btn sm" onClick={() => answer(pending.requestId, false)} title={`Tell ${agent} to keep planning`}>
                  Keep planning
                </button>
                <button className="btn sm" onClick={() => answer(pending.requestId, true, "default")} title={`${agent} asks before each edit`}>
                  Build, asking first
                </button>
                <button className="btn sm primary" onClick={() => answer(pending.requestId, true, "acceptEdits")} title={`${agent} edits files without asking`}>
                  Build and accept edits
                </button>
              </span>
            </div>
          ) : pending?.questions?.length ? (
            <QuestionCard key={pending.requestId} request={pending} agent={agent} onAnswer={(allow, extras) => answer(pending.requestId, allow, undefined, extras)} />
          ) : (
            pending && <ApprovalBanner key={pending.requestId} request={pending} agent={agent} cwd={cwd} onAnswer={(allow, extras) => answer(pending.requestId, allow, undefined, extras)} />
          )}

          <Asides list={asides.list} agent={agent} onRetry={asides.retry} onClose={asides.close} />
          <BackgroundStrip tasks={background} agents={agentTasks.tasks} onStopAgent={agentTasks.ctx.stop} transcript={t} cwd={cwd} />
          <Composer
            draftKey={sessionId}
            machine={socket.machine}
            cwd={cwd}
            label="Message"
            placeholder={
              home
                ? "A home session: read only here"
                : summary?.live
                  ? `Reply to ${agent}`
                  : fork && copyOffered
                    ? `Message ${agent} in a new copy of this session`
                    : `Message ${agent} to carry on here`
            }
            sendLabel={fork && copyOffered ? "Send as a new copy" : undefined}
            blocked={home ? HOME_BLOCKED : openElsewhere && !fork ? ELSEWHERE_BLOCKED : null}
            connected={connected}
            sendsOffline
            working={busy}
            attached={Boolean(pending || asks[0] || rewinds.rewind)}
            commands={commands}
            onWantCommands={wantCommands}
            agents={agentTypes}
            settings={settings}
            onSettings={setSettings}
            mode={mode}
            onMode={changeMode}
            queue={queue}
            openPicker={openPicker}
            onUnqueue={(id) => socket.send({ type: "unqueue", sessionId, id })}
            onSend={send}
            onAside={home ? undefined : asides.ask}
            onStop={stop}
            restore={restore}
            replyTo={replyTo}
            onClearReply={() => setReplyTo(null)}
            incoming={incoming}
          />
          {summary?.live && <ModStatusStrip items={modStatus} />}
        </div>
        <Toasts toasts={toasts.toasts} onDismiss={toasts.dismiss} />
        {!panel && <PanelRail transcript={t} version={version} onPanel={onPanel} />}
      </main>
      {panel && (panel !== "mods" || modsShown) && (
        <div className={`panel-col ${modsShown ? "with-mods" : ""}`}>
          {panel !== "mods" && (
            <SidePanel
              transcript={t}
              version={version}
              sessionId={sessionId}
              machine={socket.machine}
              machineName={machineName}
              cwd={cwd}
              busy={busy}
              panel={panel}
              // Closing the Workbench leaves the Mods section showing on its own.
              onPanel={(p) => onPanel(p === null && modsShown ? "mods" : p)}
              onNotice={notice}
              extraTabs={panelTabs}
            />
          )}
          {modsShown && <ModDock layout={mods} underWorkbench={panel !== "mods"} onHide={hideMods} />}
        </div>
      )}
    </Providers>
  );
}

/** What the session's parts read from context: the workbench, and where mods draw. */
function Providers({
  workbench,
  mods,
  chat,
  agents,
  background,
  children,
}: {
  workbench: Parameters<typeof WorkbenchProvider>[0]["value"];
  mods: ReturnType<typeof useModSiteState>;
  chat: ChatActions;
  agents: AgentsContext;
  background: { socket: Socket; sessionId: string };
  children: ReactNode;
}) {
  return (
    <ModSites value={mods}>
      <WorkbenchProvider value={workbench}>
        <ChatActionsProvider value={chat}>
          <AgentsProvider value={agents}>
            <BackgroundContext.Provider value={background}>{children}</BackgroundContext.Provider>
          </AgentsProvider>
        </ChatActionsProvider>
      </WorkbenchProvider>
    </ModSites>
  );
}

/** Whether the conversation has a reply from Claude yet. */
function t0HasReply(t: Transcript): boolean {
  return t.items.some((i) => i.kind === "assistant");
}

/** Show or hide Claude's thinking, per session, remembered in this browser. Shown by default. */
function useThinkingHidden(sessionId: string): [boolean, (hide: boolean) => void] {
  const key = `clod.hideThinking.${sessionId}`;
  const read = () => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  };
  const [hidden, setHidden] = useState(read);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setHidden(read()), [key]);
  const set = useCallback(
    (hide: boolean) => {
      setHidden(hide);
      try {
        if (hide) localStorage.setItem(key, "1");
        else localStorage.removeItem(key);
      } catch {
        // a private window: it lasts this visit
      }
    },
    [key],
  );
  return [hidden, set];
}


/** The details card's branch row: what waits, such as "2 to push · 3 not committed". */
function gitNote(st: { ahead: number; behind: number; files: unknown[]; pr: { number: number } | null }): string {
  const bits: string[] = [];
  if (st.files.length) bits.push(`${st.files.length} not committed`);
  if (st.ahead) bits.push(`${st.ahead} to push`);
  if (st.behind) bits.push(`${st.behind} to pull`);
  if (st.pr) bits.push(`#${st.pr.number}`);
  return bits.join(" · ");
}

/** An MCP server down or waiting for a sign-in: the header's tools chip says so on a wide screen.
 *  A phone hides that chip, so the details button carries a dot instead. Red beats amber. */
function headerAttention(servers: McpServerInfo[]): { tone: "bad" | "warn"; why: string } | null {
  const bad = mcpProblems(servers);
  if (!bad.length) return null;
  const auth = bad.every((s) => s.status === "needs-auth");
  const n = bad.length;
  return { tone: auth ? "warn" : "bad", why: `${n === 1 ? "an MCP server" : `${n} MCP servers`} ${auth ? (n === 1 ? "needs" : "need") + " a sign-in" : (n === 1 ? "needs" : "need") + " a look"}` };
}
