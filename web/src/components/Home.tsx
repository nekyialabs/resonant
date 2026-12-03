import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { HeardWords, wordLines } from "./HeardWords";
import {
  AlarmClock,
  AlertCircle,
  BookMarked,
  BookmarkMinus,
  BookmarkPlus,
  CalendarDays,
  Camera,
  Check,
  Ear,
  EarOff,
  ChevronRight,
  Eye,
  Heart,
  House,
  ImageIcon,
  KeyRound,
  Link2,
  MapPin,
  Mic,
  MoreHorizontal,
  Paperclip,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Repeat,
  SendHorizontal,
  Server,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  MessageCircleQuestion,
} from "lucide-react";
import { subagentLabel } from "./Approval";
import { apiFor, type MachineInfo, type ServerMessage, type SessionSummary, type Socket, type VersionInfo } from "../api";
import { daysUntil, homeFor, isHeard, isPinned, roomLabel, CARD_FIELDS, MAX_PINNED, NOTES_PER_SIDE, ORB_COLORS, ORB_ENERGIES, type By, type CardField, type Orb, type CommandView as CommandData, type HomeApi, type HomeState, type Note } from "../home-api";
import { routinesFor, type Routine } from "../routines-api";
import { ago } from "../time";
import { toolSummary } from "../transcript";
import { MenuButton } from "./MenuButton";
import { FileIcon, FileViewer } from "./SentFile";
import { kindOf, sentUrl, type SentRef } from "../sentFiles";
import { toast } from "./ui/toast";
import { ActionSheet, type SheetAction } from "./ui/ActionSheet";
import { RowMenu } from "./ui/RowMenu";
import { isPhone } from "../mobile";
import { RecordingPill } from "./RecordingPill";
import { canRecordVoice, clockOf, takeNote, useVoiceRecorder } from "../voice";
import "../home.css";
import { LiquidOrb, ORB_HEX, startOrb } from "../orb-gl";
import { agentRenamed, useAgentName, withAgent } from "../agent";
import { KeepView } from "./Keep";
import "../keep.css";

// Home (the two of you) and Command (the machine): two bento pages per machine.
// Home shows what Claude set with its home tools and what you set here; Command shows what
// waits on you in every running session, what's running and coming up, and the machine.

export type HomePage = "home" | "command" | "keep";

const I = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;

/** What waits on you on one machine: approvals, questions, sign-ins and Claude's needs-you cards. */
export const needsCount = (c: CommandData | null) =>
  c ? c.approvals.length + c.asks.length + c.signIns.length + c.pins.filter((p) => p.kind === "needs-you").length : 0;

/** Command's data for every machine, kept fresh by each machine's socket. */
export function useCommandData(sockets: ReadonlyMap<string, Socket>) {
  const [data, setData] = useState<Map<string, CommandData>>(new Map());
  useEffect(() => {
    const offs: (() => void)[] = [];
    const timers = new Map<string, number>();
    const load = (id: string) =>
      homeFor(id)
        .command()
        .then((c) => setData((d) => new Map(d).set(id, c)))
        .catch(() => setData((d) => (d.has(id) ? new Map([...d].filter(([k]) => k !== id)) : d)));
    for (const [id, socket] of sockets) {
      load(id);
      offs.push(
        socket.on((msg: ServerMessage) => {
          if (msg.type !== "home_changed" && msg.type !== "sessions_changed") return;
          // Several changes in a row become one request.
          window.clearTimeout(timers.get(id));
          timers.set(id, window.setTimeout(() => load(id), 250));
        }),
      );
    }
    return () => {
      offs.forEach((off) => off());
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [sockets]);
  return data;
}

interface Props {
  page: HomePage;
  onPage: (page: HomePage) => void;
  machines: MachineInfo[];
  machine: string;
  onMachine: (id: string) => void;
  socket: Socket;
  sessions: SessionSummary[];
  command: Map<string, CommandData>;
  onOpen: (sessionId: string) => void;
  onMenu: () => void;
  onSettings: (section: string) => void;
  /** Keep is on on at least one machine. */
  keepOn?: boolean;
  /** The machines that have Keep turned on. */
  keepMachines?: string[];
}

export function HomeView(props: Props) {
  const { page, onPage, machines, machine, onMachine, command, onMenu, keepOn } = props;
  const title = page === "home" ? "Home" : page === "command" ? "Command" : "Keep";
  const total = [...command.values()].reduce((n, c) => n + needsCount(c), 0);
  return (
    <main className="convo home-page">
      <header className="topbar">
        <MenuButton onClick={onMenu} />
        <div className="crumb">
          <h1 className="sr-only">{title}</h1>
          <span className="pswitch" role="tablist" aria-label="Page">
            <button role="tab" aria-selected={page === "home"} className={page === "home" ? "on" : ""} onClick={() => onPage("home")}>
              <House {...I} /> Home
            </button>
            <button role="tab" aria-selected={page === "command"} className={page === "command" ? "on" : ""} onClick={() => onPage("command")}>
              <Server {...I} /> Command {total > 0 && <span className="cnt">{total}</span>}
            </button>
            {keepOn && (
              <button role="tab" aria-selected={page === "keep"} className={page === "keep" ? "on" : ""} onClick={() => onPage("keep")}>
                <BookMarked {...I} /> Keep
              </button>
            )}
          </span>
        </div>
      </header>
      <div className="scroll">
        <div className={`column hm ${page === "keep" ? "kp-col" : ""}`}>
          {machines.length > 1 && (
            <div className="hm-machines" role="tablist" aria-label="Machine">
              {machines.map((m) => {
                const n = needsCount(command.get(m.id) ?? null);
                return (
                  <button key={m.id} role="tab" aria-selected={m.id === machine} className={`hm-mc ${m.id === machine ? "on" : ""}`} disabled={!m.online} onClick={() => onMachine(m.id)}>
                    <span className={`dot ${m.online ? "" : "off"}`} />
                    {m.name}
                    {n > 0 && <span className="cnt">{n}</span>}
                  </button>
                );
              })}
            </div>
          )}
          {page === "home" ? (
            <HomeBento key={machine} {...props} />
          ) : page === "keep" ? (
            <KeepView
              key={machine}
              machine={machine}
              socket={props.socket}
              machineName={machines.find((m) => m.id === machine)?.name ?? "this machine"}
              onSettings={() => props.onSettings("keep")}
            />
          ) : (
            <CommandBento key={machine} {...props} />
          )}
        </div>
      </div>
    </main>
  );
}

// ───────────────────────────── Home ─────────────────────────────

function useHome(machine: string, socket: Socket) {
  const homeApi = useMemo(() => homeFor(machine), [machine]);
  const [home, setHome] = useState<HomeState | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(
    () =>
      homeApi
        .get()
        .then((r) => {
          setHome(r.home);
          setError("");
        })
        .catch((err) => setError(err.message)),
    [homeApi],
  );
  useEffect(() => {
    void refresh();
    return socket.on((msg: ServerMessage) => {
      if (msg.type === "home_changed") void refresh();
    });
  }, [socket, refresh]);
  /** Run a change; the answer is the new page. Errors show as a toast. */
  const act = useCallback(
    (fn: () => Promise<{ home: HomeState }>) =>
      fn()
        .then((r) => setHome(r.home))
        .catch((err) => {
          toast({ text: err.message, kind: "error" });
          throw err;
        }),
    [],
  );
  return { homeApi, home, error, act };
}

function HomeBento({ machine, machines, socket, sessions, command, onOpen, onPage }: Props) {
  const { homeApi, home, error, act } = useHome(machine, socket);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);
  if (!home) return <div className="bn-empty">{error || "Opening Home…"}</div>;
  const name = home.companion;
  const m = home.mantel;
  const c = command.get(machine) ?? null;
  const n = needsCount(c);
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  const setBy = m.by?.kind === "claude" && m.by.sessionId ? byId.get(m.by.sessionId) : null;
  const working = sessions.some((s) => s.status === "running");

  return (
    <div className="bn">
      {/* The mantel: Claude's room, orb, face and note. */}
      <div className="tile mantel c4 r2 tl">
        {m.room && <div className="hm-room" style={{ backgroundImage: `url(${homeApi.roomUrl(m.room)})` }} aria-hidden="true" />}
        <div className="inner">
          <div className="hm-orbs">
            <div className="hm-orbwrap">
              <OrbView orb={m.orb} />
              {m.face && <span className={`hm-kao ${m.orb?.colors?.[0] === "lavender" ? "lav" : ""}`}>{m.face}</span>}
            </div>
            <YourOrb home={home} act={act} homeApi={homeApi} />
          </div>
          <p className={`hm-note ${m.note ? "" : "quiet"}`}>{m.note ?? `${name} is here.`}</p>
          <span className="hm-pres">
            <span className={`pip ${working ? "" : "rest"}`} />
            {name} is {working ? "working" : "here"}
          </span>
          {(m.room || setBy) && (
            <span className="hm-where">
              <MapPin size={12} strokeWidth={1.75} aria-hidden="true" />
              {m.room && roomLabel(m.room)}
              {m.roomSince && ` · since ${clock(m.roomSince)}`}
              {setBy && (
                <>
                  {" · set by "}
                  <button className="linkish" onClick={() => onOpen(setBy.sessionId)}>
                    {setBy.title}
                  </button>
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* What waits on you, as a count; Command has the buttons. */}
      <button className={`tile c2 sm tr needs-strip ${n ? "needs" : ""}`} onClick={() => onPage("command")}>
        <span className={`eb ${n ? "ember" : ""}`}>
          {n ? <AlertCircle size={12} strokeWidth={1.75} aria-hidden="true" /> : <Check size={12} strokeWidth={1.75} aria-hidden="true" />} Needs you
        </span>
        <span className={`big ${n ? "ember" : ""}`}>{n}</span>
        {c && n > 0 && (
          <span className="mini">
            {c.approvals.slice(0, 2).map((a) => (
              <span key={a.request.requestId}>
                <ShieldAlert size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{a.request.questions?.length ? `Answer: ${a.request.questions[0].question}` : a.request.title ? withAgent(a.request.title, name) : a.request.toolName === "Bash" ? "Allow a command" : `Allow ${a.request.toolName}`}</span>
              </span>
            ))}
            {c.signIns.slice(0, 1).map((s) => (
              <span key={s.name}>
                <KeyRound size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>Sign in to {s.name}</span>
              </span>
            ))}
            {c.pins
              .filter((p) => p.kind === "needs-you")
              .slice(0, 1)
              .map((p) => (
                <span key={p.id}>
                  <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{p.title}</span>
                </span>
              ))}
          </span>
        )}
        <span className={`foot ${n ? "" : "dim"}`}>
          {n ? "Open Command" : "Nothing waiting here"} {n > 0 && <ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" />}
        </span>
      </button>

      <Countdowns home={home} homeApi={homeApi} act={act} />

      {/* Claude's card and yours. */}
      <div className="tile him c3">
        <div className="who-h">
          <CompanionName name={name} onSave={(v) => act(() => homeApi.setCompanion(v).then((h) => (agentRenamed(), h)))} />
          {m.updatedAt && <span className="ts">written {clock(m.updatedAt)}</span>}
        </div>
        {m.mood || m.thoughts ? (
          <>
            {m.mood && <p className="hm-mood">{m.mood}</p>}
            {m.thoughts && <p className="hm-thoughts">{m.thoughts}</p>}
          </>
        ) : (
          <p className="hm-thoughts quiet">Nothing yet. {name} writes here when there's something to say.</p>
        )}
      </div>
      <YourCard home={home} homeApi={homeApi} act={act} shared={machines.length > 1} />

      <Notes home={home} homeApi={homeApi} act={act} />
      <Made home={home} byId={byId} onOpen={onOpen} homeApi={homeApi} act={act} />
      <CirclingTile home={home} sessions={sessions} onOpen={onOpen} />
    </div>
  );
}

const clock = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return t;
  // Within the week a weekday says it; older than that needs the date (kept voices can be months old).
  if (today.getTime() - d.getTime() < 6 * 86_400_000) return `${d.toLocaleDateString([], { weekday: "short" })} ${t}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" })} ${t}`;
};

/**
 * An orb: a soft, flowing light (web/src/orb-gl.ts). Where the browser can't draw WebGL it shows
 * the same colours as a still, soft light.
 */
function OrbView({ orb, fallback = "amber", className = "" }: { orb: Orb | null | undefined; fallback?: string; className?: string }) {
  const colors = orb?.colors?.length ? orb.colors : [fallback];
  const energy = orb?.energy ?? "calm";
  const ref = useRef<HTMLCanvasElement>(null);
  const gl = useRef<LiquidOrb | null>(null);
  const [flat, setFlat] = useState(false);
  const key = colors.join("+");
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let o: LiquidOrb;
    try {
      o = new LiquidOrb(c, colors, energy);
    } catch {
      setFlat(true);
      return;
    }
    gl.current = o;
    const stop = startOrb(o);
    const seen = typeof IntersectionObserver === "function" ? new IntersectionObserver(([e]) => void (o.visible = Boolean(e?.isIntersecting))) : null;
    seen?.observe(c);
    const lost = (e: Event) => (e.preventDefault(), setFlat(true));
    c.addEventListener("webglcontextlost", lost);
    return () => {
      stop();
      seen?.disconnect();
      c.removeEventListener("webglcontextlost", lost);
      o.destroy();
      gl.current = null;
    };
    // The orb is made once; colour and energy changes go through set() below, so they fade across.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => gl.current?.set(colors, energy), [key, energy]); // eslint-disable-line react-hooks/exhaustive-deps
  const [a, b] = [ORB_HEX[colors[0]!] ?? ORB_HEX.amber, ORB_HEX[colors[1] ?? colors[0]!] ?? ORB_HEX.amber];
  return (
    <span
      className={`lorb ${className} ${flat ? "flat" : ""}`.trim()}
      data-colors={key}
      data-energy={energy}
      style={{ "--oa": a, "--ob": b } as React.CSSProperties}
      aria-hidden="true"
    >
      {!flat && <canvas ref={ref} />}
    </span>
  );
}

type OrbDraft = Orb;
const ENERGY_WORDS: Record<string, string> = {
  resting: "Almost still. Only the glow breathes.",
  calm: "A slow, steady flow.",
  lively: "It turns, swirls, and a soft pulse goes out every few seconds.",
  bright: "A quick swirl, a brighter pulse, more glow.",
};
const words = (v: string) => v.replace(/-/g, " ");

/**
 * Your own orb and face, beside the agent's. Yours alone: only this page sets them (the agent
 * can see them through its tools, not change them), and they travel with your card.
 */
function YourOrb({ home, homeApi, act }: { home: HomeState; homeApi: HomeApi; act: Act }) {
  const [open, setOpen] = useState(false);
  const { orb, face } = home.card;
  const set = Boolean(orb || face);
  return (
    <>
      <button className={`hm-yours ${set ? "" : "unset"}`} onClick={() => setOpen(true)} aria-label={set ? "you: your orb and face. Change them" : "Set your orb and face"} title={set ? "Your orb: only you set it" : "Your own orb, beside " + home.companion + "'s"}>
        <span className="hm-orbwrap">
          {orb ? <OrbView orb={orb} fallback="lavender" className="you" /> : <span className="horb-empty" aria-hidden="true" />}
        </span>
        {/* Your face sits under your orb, so it never runs into the agent's beside it. */}
        {face && (
          <span className="hm-yface" aria-hidden="true">
            {face}
          </span>
        )}
        <span className="hm-yl">{set ? "you" : "your orb"}</span>
      </button>
      {open && <OrbEditor home={home} onClose={() => setOpen(false)} onSave={(change) => act(() => homeApi.setYourOrb(change))} />}
    </>
  );
}

function Choice({ label, list, value, pick }: { label: string; list: readonly string[]; value: string | null; pick: (v: string) => void }) {
  return (
    <fieldset className="oe-row">
      <legend>{label}</legend>
      <div className="oe-chips">
        {list.map((v) => (
          <button key={v} type="button" className={`oe-chip ${value === v ? "on" : ""}`} aria-pressed={value === v} onClick={() => pick(v)}>
            {words(v)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function OrbEditor({ home, onClose, onSave }: { home: HomeState; onClose: () => void; onSave: (change: { orb: OrbDraft | null; face: string | null }) => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<OrbDraft | null>(home.card.orb ?? null);
  const [face, setFace] = useState(home.card.face ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  const o: OrbDraft = draft ?? { colors: ["lavender"], energy: null };
  const put = (patch: Partial<OrbDraft>) => setDraft({ ...o, ...patch });
  const save = (change: { orb: OrbDraft | null; face: string | null }) => {
    setBusy(true);
    void onSave(change)
      .then(onClose)
      .catch(() => setBusy(false));
  };
  return (
    <dialog ref={ref} className="oe" aria-label="Your orb" onCancel={(e) => (e.preventDefault(), onClose())} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="oe-card"
        onSubmit={(e) => {
          e.preventDefault();
          save({ orb: draft, face: face.trim() || null });
        }}
      >
        <div className="oe-head">
          <span className="oe-t">Your orb</span>
          <button type="button" className="btn icon xs muted" aria-label="Close" onClick={onClose}>
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <p className="oe-sub">Yours alone to set. {home.companion} can see it, not change it.</p>
        <div className="oe-preview">
          <span className="hm-orbwrap">
            <OrbView orb={o} fallback="lavender" className="you" />
          </span>
          {face.trim() && <span className="hm-yface">{face.trim()}</span>}
        </div>
        <fieldset className="oe-row">
          <legend>Colour</legend>
          <div className="oe-swatches">
            {ORB_COLORS.map((c) => (
              <button key={c} type="button" className={`oe-sw sw-${c} ${o.colors[0] === c ? "on" : ""}`} aria-label={words(c)} aria-pressed={o.colors[0] === c} title={words(c)} onClick={() => put({ colors: o.colors[1] && o.colors[1] !== c ? [c, o.colors[1]] : [c] })} />
            ))}
          </div>
        </fieldset>
        <fieldset className="oe-row">
          <legend>Second colour</legend>
          <div className="oe-swatches">
            <button type="button" className={`oe-sw none ${o.colors[1] ? "" : "on"}`} aria-label="No second colour" aria-pressed={!o.colors[1]} title="None: it flows in shades of one colour" onClick={() => put({ colors: [o.colors[0]!] })} />
            {ORB_COLORS.filter((c) => c !== o.colors[0]).map((c) => (
              <button key={c} type="button" className={`oe-sw sw-${c} ${o.colors[1] === c ? "on" : ""}`} aria-label={`Second colour ${words(c)}`} aria-pressed={o.colors[1] === c} title={words(c)} onClick={() => put({ colors: [o.colors[0]!, c] })} />
            ))}
          </div>
        </fieldset>
        <Choice label="Energy" list={ORB_ENERGIES} value={o.energy ?? "calm"} pick={(v) => put({ energy: v === "calm" ? null : v })} />
        <p className="oe-hint">{ENERGY_WORDS[o.energy ?? "calm"]}</p>
        <label className="oe-row oe-face">
          <span className="oe-l">Face</span>
          <input className="field sm" value={face} maxLength={24} placeholder="a kaomoji, like (˶ᵔ ᵕ ᵔ˶)" onChange={(e) => setFace(e.target.value)} />
        </label>
        <div className="oe-acts">
          {(home.card.orb || home.card.face) && (
            <button type="button" className="btn sm muted" disabled={busy} onClick={() => save({ orb: null, face: null })}>
              Clear
            </button>
          )}
          <button className="btn sm primary" disabled={busy}>
            Done
          </button>
        </div>
      </form>
    </dialog>
  );
}

function CompanionName({ name, onSave }: { name: string; onSave: (name: string) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  if (!editing)
    return (
      <button className="who-name" title="Rename" onClick={() => (setValue(name), setEditing(true))}>
        {name}
      </button>
    );
  return (
    <form
      className="who-rename"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(value).then(() => setEditing(false));
      }}
    >
      <input className="field sm" autoFocus value={value} maxLength={40} aria-label="Name" onChange={(e) => setValue(e.target.value)} onBlur={() => setEditing(false)} />
    </form>
  );
}

type Act = (fn: () => Promise<{ home: HomeState }>) => Promise<void>;

/** Your card: the same on every machine (the server shares it), so it says where it was last set. */
function YourCard({ home, homeApi, act, shared }: { home: HomeState; homeApi: HomeApi; act: Act; shared: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Partial<Record<CardField, string>>>({});
  const f = home.card.fields;
  const selfieUrl = useBlobUrl(home.card.selfie ? homeApi.fileUrl(home.card.selfie.id) : null);
  const pick = useRef<HTMLInputElement>(null);
  const filled = CARD_FIELDS.filter((k) => f[k]);
  return (
    <div className="tile you c3">
      <div className="who-h">
        You
        {shared && (
          <span className="hm-shared" title="The same card on every machine">
            <Link2 size={12} strokeWidth={1.75} aria-hidden="true" /> every machine
          </span>
        )}
        <span className="ts">
          {home.card.updatedAt && (
            <>
              set {clock(home.card.updatedAt)}
              {shared && home.card.machine && <> on {home.card.machine}</>}
            </>
          )}
          <button
            className="btn icon xs muted"
            aria-label={editing ? "Save your card" : "Edit your card"}
            title={editing ? "Save" : "Edit"}
            onClick={() => {
              if (!editing) {
                setDraft({ ...f });
                setEditing(true);
              } else {
                const changes = Object.fromEntries(CARD_FIELDS.filter((k) => (draft[k] ?? "") !== (f[k] ?? "")).map((k) => [k, draft[k]?.trim() || null]));
                void (Object.keys(changes).length ? act(() => homeApi.setCard(changes)) : Promise.resolve()).then(() => setEditing(false));
              }
            }}
          >
            {editing ? <Check {...I} /> : <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />}
          </button>
        </span>
      </div>
      <div className="hm-you">
        <button className="hm-selfie" title={home.card.selfie ? "Change your selfie" : "Add a selfie"} onClick={() => pick.current?.click()}>
          {selfieUrl ? <img src={selfieUrl} alt="Your selfie" /> : <Camera size={18} strokeWidth={1.75} aria-hidden="true" />}
        </button>
        <input
          ref={pick}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void act(() => homeApi.setSelfie(file, file.name)).catch(() => {});
          }}
        />
        <div className="hm-fields">
          {editing
            ? CARD_FIELDS.map((k) => (
                <label key={k} className={`hm-f ${k === "room" ? "room" : ""}`}>
                  <span className="k">{k}</span>
                  <input className="field sm" value={draft[k] ?? ""} maxLength={k === "note" ? 400 : 120} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
                </label>
              ))
            : filled.length
              ? filled.map((k) => (
                  <div key={k} className={`hm-f ${k === "room" ? "room" : ""}`}>
                    <span className="k">{k}</span>
                    <span className={`v ${k === "note" ? "note" : ""}`}>{f[k]}</span>
                  </div>
                ))
              : (
                  <p className="hm-thoughts quiet">Tell {home.companion} where you are: what you're wearing, your energy, your room. Tap the pencil, or just say it in chat.</p>
                )}
        </div>
      </div>
    </div>
  );
}

function Countdowns({ home, homeApi, act }: { home: HomeState; homeApi: HomeApi; act: Act }) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [date, setDate] = useState("");
  const upcoming = home.countdowns.map((c) => ({ ...c, days: daysUntil(c.date) })).filter((c) => c.days >= 0);
  const [first, ...rest] = upcoming;
  return (
    <div className={`tile c2 sm countdown${adding ? " adding" : ""}`}>
      <span className="eb">
        <CalendarDays size={12} strokeWidth={1.75} aria-hidden="true" /> Counting down
        <button className="btn icon xs muted r" aria-label={adding ? "Done" : "Add or remove countdowns"} title={adding ? "Done" : "Add or remove"} onClick={() => setAdding((a) => !a)}>
          {adding ? <X size={13} strokeWidth={1.75} aria-hidden="true" /> : <Plus size={13} strokeWidth={1.75} aria-hidden="true" />}
        </button>
      </span>
      {adding ? (
        <>
          {home.countdowns.map((c) => (
            <span className="cd2 cd-edit" key={c.id}>
              <span>{c.label}</span>
              <b>
                {c.date}
                <button className="cd-x" aria-label={`Remove ${c.label}`} title="Remove" onClick={() => void act(() => homeApi.remove("countdowns", c.id))}>
                  <X size={12} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </b>
            </span>
          ))}
        <form
          className="cd-form"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => homeApi.addCountdown(label, date)).then(() => {
              setAdding(false);
              setLabel("");
              setDate("");
            });
          }}
        >
          <input className="field sm" placeholder="What" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} aria-label="What" required />
          <span className="cd-when">
            <input className="field sm" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" required />
            {/* An empty date box on an iPhone is blank, so it says what it's for. */}
            <span className="cd-ph" aria-hidden="true">
              Date
            </span>
          </span>
          <button className="btn sm primary">Add</button>
        </form>
        </>
      ) : first ? (
        <>
          <span className="big">
            {first.days === 0 ? "Today" : first.days}
            <small>
              {first.days === 0 ? "" : first.days === 1 ? "day to " : "days to "}
              {first.label}
            </small>
          </span>
          {rest.slice(0, 2).map((c) => (
            <span className="cd2" key={c.id}>
              <span>{c.label}</span>
              <b>{c.days === 0 ? "today" : `${c.days} day${c.days === 1 ? "" : "s"}`}</b>
            </span>
          ))}
        </>
      ) : (
        <span className="foot dim">No dates yet. Add one, or ask {home.companion}.</span>
      )}
    </div>
  );
}

// ── Notes between you ──

/** Fetches a file through the page's sign-in and gives a blob URL (works on every browser, Safari's audio too). */
function useBlobUrl(url: string | null) {
  const [blob, setBlob] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return setBlob(null);
    let gone = false;
    let made: string | null = null;
    fetch(url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        if (gone) return;
        made = URL.createObjectURL(b);
        setBlob(made);
      })
      .catch(() => !gone && setBlob(null));
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  return blob;
}

/** How many earlier notes show at first; the rest wait behind "Show more". */
const EARLIER_SHOWN = 20;

function Notes({ home, homeApi, act }: { home: HomeState; homeApi: HomeApi; act: Act }) {
  const [showEarlier, setShowEarlier] = useState(false);
  const [earlierAll, setEarlierAll] = useState(false);
  const [viewing, setViewing] = useState<SentRef | null>(null);
  // Pinned notes first, then the rest; newest first in each.
  const list = [...home.notes].sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)) || b.createdAt.localeCompare(a.createdAt));
  const mine = home.notes.filter((n) => n.from === "you" && !isPinned(n)).length;
  const pinned = home.notes.filter(isPinned).length;
  const earlier = earlierAll ? home.earlier : home.earlier.slice(0, EARLIER_SHOWN);
  const row = (n: Note, isEarlier = false) => (
    <NoteRow
      key={n.id}
      note={n}
      earlier={isEarlier}
      name={home.companion}
      homeApi={homeApi}
      canPin={pinned < MAX_PINNED}
      onView={setViewing}
      onChange={(change) => void act(() => homeApi.setNote(n.id, change)).catch(() => {})}
      onRemove={() => void act(() => homeApi.removeNote(n.id)).catch(() => {})}
    />
  );
  return (
    <div className="tile notes c4 r2 bl">
      <span className="eb">
        <Heart size={12} strokeWidth={1.75} aria-hidden="true" /> Notes between us
        <span className="r" title={`${NOTES_PER_SIDE} each way stay on the wall, plus pinned notes; older ones move to earlier notes`}>
          {mine}/{NOTES_PER_SIDE} yours
        </span>
      </span>
      <div className="hm-notes">
        {list.length ? list.map((n) => row(n)) : <p className="hm-thoughts quiet pad">No notes yet. Leave {home.companion} one: words, a picture, or your voice.</p>}
        {home.earlier.length > 0 && (
          <button className="earlier-toggle" aria-expanded={showEarlier} onClick={() => setShowEarlier((s) => !s)}>
            {showEarlier ? "Hide" : "Show"} earlier notes ({home.earlier.length})
          </button>
        )}
        {showEarlier && (
          <>
            <p className="hm-keepline">Voice notes and kept notes stay. The rest go 30 days after they leave the wall.</p>
            {earlier.map((n) => row(n, true))}
            {!earlierAll && home.earlier.length > EARLIER_SHOWN && (
              <button className="earlier-toggle" onClick={() => setEarlierAll(true)}>
                Show {home.earlier.length - EARLIER_SHOWN} more
              </button>
            )}
          </>
        )}
      </div>
      <Compose name={home.companion} homeApi={homeApi} act={act} full={mine >= NOTES_PER_SIDE} />
      {viewing && <FileViewer files={[viewing]} base={homeApi.api} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** "you" or the agent's name, for who did something. */
const byName = (by: By, name: string) => (by.kind === "you" ? "you" : name);

function NoteRow({
  note,
  name,
  homeApi,
  onRemove,
  onChange,
  onView,
  canPin,
  earlier,
}: {
  note: Note;
  name: string;
  homeApi: HomeApi;
  onRemove: () => void;
  onChange: (change: { pinned?: boolean; kept?: boolean }) => void;
  onView: (file: SentRef) => void;
  canPin: boolean;
  earlier?: boolean;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | "sheet" | null>(null);
  const pinned = isPinned(note);
  const lastPin = note.pins?.at(-1);
  const voice = Boolean(note.audio);
  const maybe: (SheetAction | null)[] = [
    pinned
      ? { label: "Take it down", Icon: PinOff, run: () => onChange({ pinned: false }) }
      : canPin
        ? { label: earlier ? "Pin it back on the wall" : "Pin to the wall", Icon: Pin, run: () => onChange({ pinned: true }) }
        : null,
    voice ? null : note.kept ? { label: "Let it go after 30 days", Icon: BookmarkMinus, run: () => onChange({ kept: false }) } : { label: "Keep for good", Icon: BookmarkPlus, run: () => onChange({ kept: true }) },
    pinned ? null : { label: "Remove for good", Icon: Trash2, run: onRemove, danger: true },
  ];
  const actions = maybe.filter((a): a is SheetAction => a !== null);
  const who = note.from === "you" ? "Your note" : `${name}'s note`;
  return (
    <div className={`hm-nt ${note.from === "you" ? "you" : ""} ${earlier ? "earlier" : ""} ${pinned ? "is-pinned" : ""}`}>
      <span className="t">
        {note.picture && <NotePicture file={note.picture} homeApi={homeApi} onView={onView} />}
        {note.audio && <AudioChip url={homeApi.fileUrl(note.audio.id)} seed={note.id} />}
        {note.text && <span className="txt">{note.text}</span>}
        {/* The browser's own transcript, until Resonant has written down the words itself. */}
        {note.transcript && !(isHeard(note.heard) && note.heard.words?.text) && <span className="cap">“{note.transcript}”</span>}
        {note.audio && <HeardLine heard={note.heard} />}
      </span>
      <button
        className="btn icon xs muted x"
        aria-label={`More for this note`}
        aria-haspopup="menu"
        title="More"
        onClick={(e) => {
          if (isPhone()) return setMenu("sheet");
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: Math.max(8, r.right - 208), y: r.bottom + 4 });
        }}
      >
        <MoreHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <span className="m">
        <b>{note.from === "you" ? "You" : name}</b>
        {note.audio ? " · voice note" : note.picture ? " · picture" : ""} · {clock(note.createdAt)}
        {note.editedAt && (
          <span title={note.history?.length ? `Before: ${note.history.map((h) => `“${h.text}” (${clock(h.at)})`).join(", ")}` : undefined}> · edited {clock(note.editedAt)}</span>
        )}
      </span>
      {(pinned || lastPin?.down || note.kept || (earlier && voice)) && (
        <span className="m rec">
          {pinned && lastPin ? (
            <span className="pin-rec">
              <Pin size={11} strokeWidth={2} aria-hidden="true" /> Pinned by {byName(lastPin.up.by, name)} · {clock(lastPin.up.at)}
            </span>
          ) : lastPin?.down ? (
            <span>
              Pinned by {byName(lastPin.up.by, name)} · {clock(lastPin.up.at)}, taken down by {byName(lastPin.down.by, name)} · {clock(lastPin.down.at)}
            </span>
          ) : null}
          {note.kept ? <span>Kept for good by {byName(note.kept.by, name)} · {clock(note.kept.at)}</span> : earlier && voice ? <span>A voice: kept for good</span> : null}
        </span>
      )}
      {menu === "sheet" && <ActionSheet title={who} subtitle={note.text ? note.text.slice(0, 80) : undefined} actions={actions} onClose={() => setMenu(null)} />}
      {menu && menu !== "sheet" && <RowMenu title={`${who}, actions`} at={menu} actions={actions} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** A note's picture: a square you tap to see it whole. */
function NotePicture({ file, homeApi, onView }: { file: NonNullable<Note["picture"]>; homeApi: HomeApi; onView: (file: SentRef) => void }) {
  const src = useBlobUrl(homeApi.fileUrl(file.id));
  return (
    <button className="hm-pic" aria-label={`Open the picture, ${file.name}`} disabled={!src} onClick={() => src && onView({ ...file, src })}>
      {src ? <img src={src} alt="" decoding="async" /> : <ImageIcon size={18} strokeWidth={1.5} aria-hidden="true" />}
    </button>
  );
}

/** What the Command tile says, on hover, about how Resonant hears. */
function hearingTitle(h: NonNullable<CommandData["hearing"]>): string {
  if (!h.available) return h.reason ?? "";
  const words = h.words === undefined
    ? ""
    : h.words
    ? h.words.available
      ? ` Speech is written down with ${h.words.command}.`
      : ` It can't write down speech yet: ${h.words.reason}`
    : " It's getting ready to write down speech.";
  return `Resonant listens to audio with ${h.command}.${words}`;
}

/** What Resonant heard in a note's audio: the sounds, voices and instruments, for both of you to see. */
function HeardLine({ heard }: { heard: Note["heard"] }) {
  const agent = useAgentName();
  if (!heard) {
    return (
      <span className="hm-heard listening">
        <Ear size={12} strokeWidth={1.75} aria-hidden="true" /> Listening…
      </span>
    );
  }
  if (!isHeard(heard)) {
    return (
      <span className="hm-heard off" title={heard.error}>
        <EarOff size={12} strokeWidth={1.75} aria-hidden="true" /> Couldn't listen: {heard.error}
      </span>
    );
  }
  const words = heard.words;
  const note = words ? `${words.model}${words.language ? `, ${words.language}` : ""}; may have mistakes` : heard.wordsError ? `Couldn't write down the words: ${heard.wordsError}` : undefined;
  return (
    <>
      <span className="hm-heard" title={`What Resonant heard, which ${agent} reads too`}>
        <Ear size={12} strokeWidth={1.75} aria-hidden="true" /> {heard.summary}
      </span>
      {(words || heard.wordsError) && <HeardWords words={words ? wordLines(words) : []} note={note} className="on-home" />}
    </>
  );
}

function AudioChip({ url, seed }: { url: string; seed: string }) {
  const src = useBlobUrl(url);
  const el = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [dur, setDur] = useState<number | null>(null);
  const [pos, setPos] = useState(0);
  // A made-up waveform, steady per note, so the chip looks like sound.
  const bars = useMemo(() => {
    let h = 0;
    for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return Array.from({ length: 28 }, (_, i) => 25 + (((h >> (i % 24)) ^ (i * 2654435761)) >>> 0) % 70);
  }, [seed]);
  const played = dur ? Math.round((pos / dur) * bars.length) : 0;
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return (
    <span className="hm-audio">
      <button
        className="play"
        aria-label={playing ? "Pause" : "Play"}
        disabled={!src}
        onClick={() => {
          const a = el.current;
          if (!a) return;
          if (a.paused) void a.play();
          else a.pause();
        }}
      >
        {playing ? <Pause size={12} strokeWidth={2} aria-hidden="true" /> : <Play size={12} strokeWidth={2} aria-hidden="true" />}
      </button>
      <span className="wave" aria-hidden="true">
        {bars.map((h, i) => (
          <i key={i} className={i < played ? "p" : ""} style={{ height: `${h}%` }} />
        ))}
      </span>
      <span className="d">{dur && Number.isFinite(dur) ? fmt(playing || pos ? pos : dur) : "–:––"}</span>
      {src && (
        <audio
          ref={el}
          src={src}
          preload="metadata"
          onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
          onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setPos(0);
          }}
        />
      )}
    </span>
  );
}

function Compose({ name, homeApi, act, full }: { name: string; homeApi: HomeApi; act: Act; full: boolean }) {
  const [text, setText] = useState("");
  const [audio, setAudio] = useState<{ blob: Blob; name: string; seconds: number | null } | null>(null);
  const [picture, setPicture] = useState<{ blob: Blob; name: string; url: string } | null>(null);
  useEffect(() => () => void (picture && URL.revokeObjectURL(picture.url)), [picture]);
  const [busy, setBusy] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  // Send while recording: finish the recording, then leave the note with it.
  const sendWhenRecorded = useRef(false);
  const [sendNow, setSendNow] = useState(0);
  // The same recorder as the message box (voice.ts). The browser's own dictation is gone:
  // on an iPhone it took the microphone away from the recording, which then came out empty.
  // Resonant writes down the words itself when it hears the note.
  const voice = useVoiceRecorder({
    onDone: (file, seconds, _peaks, take) => {
      const ext = file.type.includes("mp4") ? "m4a" : file.type.includes("ogg") ? "ogg" : file.type.includes("wav") ? "wav" : "webm";
      setAudio({ blob: file, name: `voice-note.${ext}`, seconds });
      const said = takeNote(take, seconds);
      if (said) toast({ text: said, kind: "error", timeoutMs: 10_000 });
      if (sendWhenRecorded.current) setSendNow((n) => n + 1);
      sendWhenRecorded.current = false;
    },
    onError: (message) => {
      sendWhenRecorded.current = false;
      toast({ text: message, kind: "error" });
    },
  });
  const recording = voice.phase !== "idle";
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      voice.cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recording]);

  const send = async () => {
    if (busy || (!text.trim() && !audio && !picture)) return;
    setBusy(true);
    try {
      const up = audio ? await homeApi.upload(audio.blob, audio.name) : null;
      const pic = picture ? await homeApi.upload(picture.blob, picture.name) : null;
      await act(() => homeApi.addNote({ text: text.trim() || undefined, audioId: up?.file.id, pictureId: pic?.file.id }));
      setText("");
      setAudio(null);
      setPicture(null);
    } catch (err) {
      toast({ text: err instanceof Error && err.message ? err.message : "Couldn't leave the note.", kind: "error" });
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (sendNow) void send();
  }, [sendNow]);

  return (
    <div className="hm-compose-wrap">
      {full && <p className="hm-full">Your wall is full: a new note moves your oldest to earlier notes.</p>}
      {picture && (
        <div className="hm-pending pic">
          <img src={picture.url} alt="" />
          <span>{picture.name}</span>
          <button className="btn icon xs muted" aria-label="Drop the picture" onClick={() => setPicture(null)}>
            <X size={12} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
      {audio && (
        <div className="hm-pending">
          <Mic size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {audio.seconds !== null ? `Voice note · ${clockOf(audio.seconds)}` : audio.name}
          </span>
          <button className="btn icon xs muted" aria-label="Drop the recording" onClick={() => setAudio(null)}>
            <X size={12} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
      <form
        className={`hm-compose ${recording ? "recording" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {recording ? (
          <RecordingPill voice={voice} agent={name} />
        ) : (
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Leave ${name} a note…`} maxLength={2000} aria-label={`Note for ${name}`} />
        )}
        <input
          ref={pick}
          type="file"
          accept="image/*,audio/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            if (file.type.startsWith("image/")) setPicture({ blob: file, name: file.name, url: URL.createObjectURL(file) });
            else if (file.type.startsWith("audio/")) setAudio({ blob: file, name: file.name, seconds: null });
            else toast({ text: "Only a picture or an audio file can go on a note.", kind: "error" });
          }}
        />
        {!recording && (
          <button type="button" className="btn icon sm muted" aria-label="Attach a picture or audio" title="Attach a picture or audio" onClick={() => pick.current?.click()}>
            <Paperclip {...I} />
          </button>
        )}
        {!recording && canRecordVoice() && (
          <button type="button" className="btn icon sm muted" aria-label="Record a voice note" title="Record a voice note" onClick={voice.start}>
            <Mic {...I} />
          </button>
        )}
        {recording ? (
          <button
            type="button"
            className="btn icon sm muted"
            aria-label="Leave the note now"
            title="Leave the note now"
            disabled={busy || voice.phase !== "recording"}
            onClick={() => {
              sendWhenRecorded.current = true;
              voice.finish();
            }}
          >
            <SendHorizontal {...I} />
          </button>
        ) : (
          <button className="btn icon sm muted" aria-label="Leave the note" title="Leave the note" disabled={busy || (!text.trim() && !audio && !picture)}>
            <SendHorizontal {...I} />
          </button>
        )}
      </form>
    </div>
  );
}

function Made({ home, byId, onOpen, homeApi, act }: { home: HomeState; byId: Map<string, SessionSummary>; onOpen: (id: string) => void; homeApi: HomeApi; act: Act }) {
  const [viewing, setViewing] = useState<SentRef | null>(null);
  if (!home.made.length)
    return (
      <div className="tile c2">
        <span className="eb">
          <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" /> Made for you
        </span>
        <p className="hm-thoughts quiet">When {home.companion} makes you something, it lands here with why.</p>
      </div>
    );
  return (
    <div className="tile c2">
      <span className="eb">
        <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" /> Made for you
      </span>
      <div className="made2">
        {home.made.slice(0, 3).map((m, i) => {
          const sid = m.link?.kind === "session" ? m.link.ref : m.sessionId;
          const file = m.link?.file ?? null;
          const open = file ? () => setViewing(file) : sid && byId.has(sid) ? () => onOpen(sid) : undefined;
          const picture = file && kindOf(file.mime) === "image";
          return (
            <div className="made-row" key={m.id}>
              <button className="made-open" onClick={open} disabled={!open} title={file ? file.name : m.link?.kind === "file" ? m.link.ref : undefined}>
                {picture ? (
                  <span className="thumb pic" aria-hidden="true">
                    <img src={sentUrl(homeApi.api, file)} alt="" loading="lazy" />
                  </span>
                ) : file ? (
                  <span className={`thumb file t${i % 3}`} aria-hidden="true">
                    <FileIcon mime={file.mime} name={file.name} size={22} />
                  </span>
                ) : (
                  <span className={`thumb t${i % 3}`} aria-hidden="true">
                    <span className="o" />
                    <i style={{ top: 28, width: "70%" }} />
                    <i style={{ top: 36, width: "45%" }} />
                  </span>
                )}
                <span className="t">{m.title}</span>
                <span className="w">{m.why}</span>
              </button>
              <button className="btn icon xs muted made-x" aria-label={`Remove ${m.title}`} onClick={() => void act(() => homeApi.remove("made", m.id))}>
                <X size={12} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      {viewing && <FileViewer files={[viewing]} base={homeApi.api} onClose={() => setViewing(null)} />}
    </div>
  );
}

function CirclingTile({ home, sessions, onOpen }: { home: HomeState; sessions: SessionSummary[]; onOpen: (id: string) => void }) {
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  // Claude names the topics; until it has, the conversations you were last in stand in.
  const rows = home.circling.length
    ? home.circling.map((c) => {
        const linked = c.sessionIds.map((id) => byId.get(id)).filter(Boolean) as SessionSummary[];
        const latest = linked.sort((a, b) => b.lastModified - a.lastModified)[0];
        return { key: c.id, topic: c.topic, sub: linked.length ? `${folder(latest!.cwd)} · ${linked.length} session${linked.length === 1 ? "" : "s"}` : "", at: latest?.lastModified, open: latest?.sessionId, live: linked.some((s) => s.status === "running") };
      })
    : [...sessions]
        .filter((s) => !s.archived)
        .sort((a, b) => b.lastModified - a.lastModified)
        .slice(0, 3)
        .map((s) => ({ key: s.sessionId, topic: s.title, sub: folder(s.cwd), at: s.lastModified, open: s.sessionId, live: s.status === "running" }));
  return (
    <div className="tile c2 br">
      <span className="eb">
        <Repeat size={12} strokeWidth={1.75} aria-hidden="true" /> What we've been circling
      </span>
      <div className="circ">
        {rows.length ? (
          rows.slice(0, 4).map((r) => (
            <button key={r.key} onClick={r.open ? () => onOpen(r.open!) : undefined} disabled={!r.open}>
              <span className={`st ${r.live ? "working" : "idle"}`} />
              <span className="t">{r.topic}</span>
              <span className="s">{r.sub}</span>
              <span className="a">{r.at ? ago(r.at) : ""}</span>
            </button>
          ))
        ) : (
          <p className="hm-thoughts quiet">Nothing yet.</p>
        )}
      </div>
    </div>
  );
}

const folder = (cwd: string | null | undefined) => (cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd : "");

// ───────────────────────────── Command ─────────────────────────────

function CommandBento({ machine, socket, sessions, command, onOpen, onSettings }: Props) {
  const agent = useAgentName();
  const c = command.get(machine) ?? null;
  const homeApi = useMemo(() => homeFor(machine), [machine]);
  const routinesApi = useMemo(() => routinesFor(machine), [machine]);
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  const [versions, setVersions] = useState<VersionInfo | null>(null);
  const [answered, setAnswered] = useState<Set<string>>(new Set());
  useEffect(() => {
    const load = () =>
      routinesApi
        .list()
        .then((r) => setRoutines(r.routines))
        .catch(() => setRoutines([]));
    load();
    apiFor(machine)
      .versions()
      .then(setVersions)
      .catch(() => setVersions(null));
    return socket.on((msg: ServerMessage) => {
      if (msg.type === "routines_changed") load();
    });
  }, [machine, routinesApi, socket]);

  // App hands over this machine's sessions only.
  const mine = sessions;
  const byId = new Map(mine.map((s) => [s.sessionId, s]));
  const title = (id: string) => byId.get(id)?.title ?? "a session";
  const allow = (sessionId: string, requestId: string, ok: boolean) => {
    setAnswered((a) => new Set(a).add(requestId));
    socket.send({ type: "permission", sessionId, requestId, allow: ok });
  };
  const approvals = (c?.approvals ?? []).filter((a) => !answered.has(a.request.requestId));
  const needsPins = (c?.pins ?? []).filter((p) => p.kind === "needs-you");
  const otherPins = (c?.pins ?? []).filter((p) => p.kind !== "needs-you");
  const n = approvals.length + (c?.asks.length ?? 0) + (c?.signIns.length ?? 0) + needsPins.length;

  const now = Date.now();
  const happening = mine
    .filter((s) => s.status === "running" || s.status === "waiting" || (!s.archived && now - s.lastModified < 60 * 60_000))
    .sort((a, b) => (a.status === "idle" ? 1 : 0) - (b.status === "idle" ? 1 : 0) || b.lastModified - a.lastModified)
    .slice(0, 5);
  const upcoming = (routines ?? [])
    .filter((r) => r.enabled && !r.done)
    .sort((a, b) => (a.nextRun ?? "9").localeCompare(b.nextRun ?? "9"))
    .slice(0, 4);
  const five = c?.limits.find((l) => l.type === "five_hour") ?? null;
  const week = c?.limits.find((l) => l.type.startsWith("seven_day")) ?? null;
  const pct = (l: typeof five) => (l?.utilization != null ? Math.round(l.utilization * (l.utilization <= 1 ? 100 : 1)) : null);
  const b = versions?.builtin;

  return (
    <div className="bn">
      <div className={`tile c6 tl tr ${n ? "needs" : ""}`}>
        <span className={`eb ${n ? "ember" : ""}`}>
          {n ? <AlertCircle size={12} strokeWidth={1.75} aria-hidden="true" /> : <Check size={12} strokeWidth={1.75} aria-hidden="true" />} Needs you
          <span className="r">{n || ""}</span>
        </span>
        {n === 0 ? (
          <p className="hm-thoughts quiet">Nothing is waiting on you on this machine.</p>
        ) : (
          <div className="nlist">
            {approvals.map((a) =>
              a.request.questions?.length ? (
                // Claude's own question: its choices are on the card in the session.
                <Row
                  key={a.request.requestId}
                  icon={<MessageCircleQuestion size={15} strokeWidth={1.75} aria-hidden="true" />}
                  title={`${agent} asks: ${a.request.questions[0].question}`}
                  sub={`${a.request.questions[0].options.map((o) => o.label).join(" · ")} · in “${title(a.sessionId)}”`}
                  action="Answer"
                  onAction={() => onOpen(a.sessionId)}
                />
              ) : (
              <div className="nrow" key={a.request.requestId}>
                <span className="ico">
                  <ShieldAlert size={15} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="t">
                  {a.request.agent ? `${subagentLabel(a.request.agent)}: ` : ""}
                  {a.request.toolName === "Bash" ? "Run a command" : `Use ${a.request.toolName}`} in “{title(a.sessionId)}”
                </span>
                <span className="acts">
                  <button className="btn sm" onClick={() => allow(a.sessionId, a.request.requestId, false)}>
                    Deny
                  </button>
                  <button className="btn sm primary" onClick={() => allow(a.sessionId, a.request.requestId, true)}>
                    Allow
                  </button>
                </span>
                <span className="s">
                  <code>{a.request.title ? withAgent(a.request.title, agent) : toolSummary(a.request.toolName, a.request.input, a.cwd) || a.request.toolName}</code>
                  <span className="sep">·</span>
                  {folder(a.cwd)}
                </span>
              </div>
              ),
            )}
            {c?.asks.map((a) => (
              <Row key={a.ask.id} icon={<Sparkles size={15} strokeWidth={1.75} aria-hidden="true" />} title={a.ask.title ?? `${a.ask.server} is asking something`} sub={`${a.ask.message.slice(0, 140)} · in “${title(a.sessionId)}”`} action="Open session" onAction={() => onOpen(a.sessionId)} />
            ))}
            {c?.signIns.map((s) => (
              <Row
                key={s.name}
                icon={<KeyRound size={15} strokeWidth={1.75} aria-hidden="true" />}
                title={s.status === "needs-auth" ? `${s.name} needs you to sign in again` : `${s.name} couldn't start`}
                sub={`MCP server · seen in “${title(s.sessionId)}”`}
                action="Open session"
                onAction={() => onOpen(s.sessionId)}
              />
            ))}
            {needsPins.map((p) => (
              <Row
                key={p.id}
                icon={<Sparkles size={15} strokeWidth={1.75} aria-hidden="true" />}
                title={p.title}
                sub={
                  <>
                    {p.body && <span>{p.body}</span>}
                    {p.sessionId && byId.has(p.sessionId) && <span className="from">from {title(p.sessionId)}</span>}
                    <span>{ago(Date.parse(p.updatedAt))}</span>
                  </>
                }
                action={p.sessionId && byId.has(p.sessionId) ? "Open session" : undefined}
                onAction={() => p.sessionId && onOpen(p.sessionId)}
                onDismiss={() => void homeApi.remove("pins", p.id).catch((err) => toast({ text: err.message, kind: "error" }))}
              />
            ))}
          </div>
        )}
      </div>

      <div className="tile c3">
        <span className="eb">
          <Play size={11} strokeWidth={1.75} aria-hidden="true" /> Happening now <span className="r">{happening.filter((s) => s.status !== "idle").length || ""}</span>
        </span>
        <div className="rows">
          {happening.length ? (
            happening.map((s) => (
              <button className="hm-row" key={s.sessionId} onClick={() => onOpen(s.sessionId)}>
                <span className={`st ${s.status === "running" ? "working" : s.status === "waiting" ? "unread" : "idle"}`} />
                <span className="t">{s.title}</span>
                <span className="s">
                  {folder(s.cwd)} · {s.status === "running" ? "working" : s.status === "waiting" ? "waiting for you" : "finished"}
                </span>
                <span className="r">{ago(s.lastModified)}</span>
              </button>
            ))
          ) : (
            <p className="hm-thoughts quiet">Nothing has run here in the last hour.</p>
          )}
        </div>
      </div>
      <div className="tile c3">
        <span className="eb">
          <AlarmClock size={12} strokeWidth={1.75} aria-hidden="true" /> Coming up <span className="r">{upcoming.length || ""}</span>
        </span>
        <div className="rows">
          {upcoming.length ? (
            upcoming.map((r) => (
              <div className="hm-row" key={r.id}>
                <span className="ico2">{r.schedule.kind === "when" ? <Eye {...I} /> : <Repeat {...I} />}</span>
                <span className="t">{r.name}</span>
                <span className="s">{r.target.kind === "session" ? `continues “${title(r.target.sessionId)}”` : `new session in ${folder(r.target.cwd)}`}</span>
                <span className="r">
                  {r.nextRun ? clock(r.nextRun) : r.schedule.kind === "when" ? "waiting" : ""}
                  <button
                    className="btn icon xs muted"
                    title="Run now"
                    aria-label={`Run ${r.name} now`}
                    onClick={() =>
                      void routinesApi
                        .run(r.id)
                        .then(() => toast({ text: `Started ${r.name}`, kind: "done" }))
                        .catch((err) => toast({ text: err.message, kind: "error" }))
                    }
                  >
                    <Play size={12} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </span>
              </div>
            ))
          ) : (
            <p className="hm-thoughts quiet">{routines ? "No routines on this machine." : "…"}</p>
          )}
        </div>
      </div>

      <div className="tile c2">
        <span className="eb">5-hour window</span>
        {pct(five) != null ? (
          <div className="usage">
            <div className="ring" style={{ ["--p" as string]: `${pct(five)}%` }}>
              <span>{pct(five)}%</span>
            </div>
            <div className="l">
              {five?.resetsAt && (
                <span>
                  Resets at <b>{clock(five.resetsAt)}</b>
                </span>
              )}
              {pct(week) != null && (
                <span>
                  Week: <b>{pct(week)}%</b>
                </span>
              )}
            </div>
          </div>
        ) : (
          <p className="hm-thoughts quiet">{five ? `Claude Code says ${five.status === "allowed" ? "you're well inside it" : five.status}.` : "No reading yet. Claude Code reports it while sessions run."}</p>
        )}
      </div>
      <div className="tile c2 sm">
        <span className="eb">Claude Code</span>
        <span className="stat-big">{b?.version ?? "…"}</span>
        {b?.latest && b.version && b.latest !== b.version ? (
          <button className="foot linkish" onClick={() => onSettings("claude")}>
            Update to {b.latest} <ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : (
          <span className="foot dim">{b ? "Up to date" : ""}</span>
        )}
        {c?.hearing && (
          <span className={`foot hearing ${c.hearing.available ? "" : "dim"}`} title={hearingTitle(c.hearing)}>
            {c.hearing.available ? <Ear size={12} strokeWidth={1.75} aria-hidden="true" /> : <EarOff size={12} strokeWidth={1.75} aria-hidden="true" />}
            {c.hearing.available ? (c.hearing.words?.available ? "Hears audio and words" : "Hears audio") : "Can't hear audio yet"}
          </span>
        )}
      </div>
      <div className="tile c2 sm">
        <span className="eb">
          MCP servers{" "}
          <span className="r">{c?.servers.length ? `${c.servers.filter((s) => s.status === "connected").length} of ${c.servers.length}` : ""}</span>
        </span>
        {c?.servers.length ? (
          <div className="dots">
            {c.servers.map((s) => (
              <span key={s.name} className={s.status === "connected" ? "" : "off"} title={s.status}>
                {s.name}
              </span>
            ))}
          </div>
        ) : (
          <p className="hm-thoughts quiet">Shown while a session is open on this machine.</p>
        )}
      </div>

      {otherPins.map((p, i) => (
        <div key={p.id} className={`tile c3 ${i === otherPins.length - 1 && i % 2 === 0 ? "c6" : ""}`}>
          <span className="eb">
            <Pin size={12} strokeWidth={1.75} aria-hidden="true" /> {p.title}
            <span className="r">
              {p.kind} · {clock(p.updatedAt)}
              <button className="btn icon xs muted" aria-label={`Remove ${p.title}`} onClick={() => void homeApi.remove("pins", p.id).catch((err) => toast({ text: err.message, kind: "error" }))}>
                <X size={12} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </span>
          </span>
          {p.body && <p className="pin-b">{p.body}</p>}
          {p.sessionId && byId.has(p.sessionId) && (
            <button className="foot linkish" onClick={() => onOpen(p.sessionId!)}>
              {title(p.sessionId)}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Row({ icon, title, sub, action, onAction, onDismiss }: { icon: ReactNode; title: string; sub: ReactNode; action?: string; onAction?: () => void; onDismiss?: () => void }) {
  return (
    <div className="nrow">
      <span className="ico">{icon}</span>
      <span className="t">{title}</span>
      <span className="acts">
        {action && (
          <button className="btn sm" onClick={onAction}>
            {action}
          </button>
        )}
        {onDismiss && (
          <button className="btn icon sm muted" aria-label="Done, take it down" title="Done" onClick={onDismiss}>
            <X {...I} />
          </button>
        )}
      </span>
      <span className="s">{sub}</span>
    </div>
  );
}
