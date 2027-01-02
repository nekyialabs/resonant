import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { ArrowUp, AudioLines, CircleAlert, Clock3, CornerDownRight, Crosshair, FileText, LoaderCircle, Mic, Paperclip, Pause, Pencil, Play, Reply, Square, X } from "lucide-react";
import type { ReplyRef } from "../transcript";
import type { Attachment, Effort, PermissionMode, QueuedMessage, AgentTypeInfo, SessionSettings, SlashCommandInfo } from "../../../server/protocol";
import { LOCAL, newId } from "../api";
import { SlashMenu, useSlashMenu, type PickHandler } from "./SlashMenu";
import { MentionMenu, mentionText, useMentionMenu, type MentionPick } from "./MentionMenu";
import { ModelPicker, useModels } from "./ModelPicker";
import { ModePicker, nextMode } from "./ModePicker";
import { isPhone, isTouch } from "../mobile";
import { isMac } from "../shortcuts";
import { useAgentName } from "../agent";
import type { ComposerItem } from "../workbench";
import { isPasteAsText, PASTE_MAX_BYTES, pasteGoesAsFile, pastedName, pasteSize, byteLength } from "../pasteText";
import { canRecordVoice, clockOf, takeNote, useVoiceRecorder, type VoiceTake } from "../voice";
import { isPicture, shrinkImage, sizeOf } from "../shrinkImage";
import { RecordingPill } from "./RecordingPill";
import { GifPicker } from "./GifPicker";
import { gifsIn } from "./Gif";
import { useGifKey, type Gif } from "../gifs";

// The message box, shared by a session and the New session page: a draft kept per session,
// "/" commands, "@" files, attached and pasted files, the model, effort and permission mode,
// and, while Claude works, sending at its next step (Enter) or after the turn (Ctrl+Enter).

export interface SendRequest {
  text: string;
  attachments: Attachment[];
  /** Only while Claude works. */
  when?: "steer" | "queue";
  /** The message this answers, picked with Reply. */
  replyTo?: ReplyRef;
  /** A voice message's waveform from its recording (voice.ts peaksOf), drawn while it's on its way. Page only. */
  peaks?: number[];
}

interface Props {
  /** Whose draft this is: a session id, or "new". */
  draftKey: string;
  machine?: string;
  /** The folder "@" lists files from. */
  cwd: string | null;
  label: string;
  placeholder: string;
  rows?: number;
  autoFocus?: boolean;
  connected: boolean;
  /** While not connected, a message still sends: it waits on this device and goes when the machine is back (outbox.ts). */
  sendsOffline?: boolean;
  /** Claude is working: Stop shows, and a message goes in at its next step or waits. */
  working?: boolean;
  /** Why sending can't happen now (no folder yet), or null. */
  blocked?: string | null;
  /** Waiting for the session to start. */
  starting?: boolean;
  /** An approval banner sits on top. */
  attached?: boolean;
  commands: SlashCommandInfo[] | null;
  /** Agents the "@" menu offers (writes @agent-<name>). */
  agents?: AgentTypeInfo[];
  /** The "/" or "@" menu opened: time to fetch the command and agent lists. */
  onWantCommands?: () => void;
  settings: SessionSettings;
  onSettings: (s: SessionSettings) => void;
  mode: PermissionMode;
  onMode: (m: PermissionMode) => void;
  queue?: QueuedMessage[];
  /** Open the model or mode picker (from the command palette). A new object each time. */
  openPicker?: { which: "model" | "mode" } | null;
  onUnqueue?: (id: string) => void;
  /** Returns false when the message couldn't go, so the box keeps it. */
  onSend: (req: SendRequest) => boolean;
  /** "/btw <question>": a side question that stays out of the conversation. Offered only when set. */
  onAside?: (question: string) => void;
  onStop?: () => void;
  /** Text to put back in the box (queued messages, after Stop), and files ("Edit from here"). */
  restore?: { text: string; at: number; files?: Attachment[] } | null;
  /** Text to put in the box instead of what's there (a prompt from a link). */
  replace?: { text: string; at: number } | null;
  sendLabel?: string;
  /** The message the next send answers (Reply on a message), shown above the box. */
  replyTo?: ReplyRef | null;
  onClearReply?: () => void;
  /** Things the side panel put in the box (a picked element, a mark-up, errors). A new `at` adds them. */
  incoming?: { items: ComposerItem[]; at: number } | null;
}

interface Pending extends Attachment {
  id: string;
  size: number;
  /** A preview for images. */
  url?: string;
  /** From the side panel: one chip with this label, sent along with `extra`. */
  context?: { label: string; extra: Attachment[]; icon?: "element" | "error" };
  /** Text you pasted, kept as a file because it was big: "1,204 lines · 48 KB". */
  pasted?: string;
  /** A voice message recorded here: its length in seconds, and a link to play it back. */
  recorded?: { seconds: number; url: string; peaks?: number[]; take?: VoiceTake };
  /** Still being made ready (a big picture being made smaller): what to say meanwhile. */
  busy?: string;
  /** A picture that was made smaller: how big it was when picked. */
  shrunkFrom?: number;
}

const MAX_FILES = 10;
const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|csv|tsv|ya?ml|toml|ini|cfg|conf|env\.example|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|ps1|bat|sql|log|diff|patch|svg|vue|svelte|lua|r|dart|ex|exs|clj|gradle|properties)$/i;
const LIMIT = { pdf: 20 * 1024 * 1024, text: 512 * 1024, audio: 15 * 1024 * 1024 };
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|opus|webm|flac|aiff?|wma|amr)$/i;

/** Commands the page answers itself, added to the "/" menu beside the session's own. */
const BTW: SlashCommandInfo = { name: "btw", description: "Ask a side question. It's answered here and stays out of the conversation.", argumentHint: "<question>" };
function withClientCommands(commands: SlashCommandInfo[] | null, aside: boolean): SlashCommandInfo[] | null {
  if (!commands || !aside) return commands;
  return [BTW, ...commands.filter((c) => c.name !== "btw")];
}

const draftKeyOf = (key: string) => `clod.draft.${key}`;
export function readDraft(key: string): string {
  try {
    return localStorage.getItem(draftKeyOf(key)) ?? "";
  } catch {
    return "";
  }
}
function writeDraft(key: string, text: string) {
  try {
    if (text.trim()) localStorage.setItem(draftKeyOf(key), text);
    else localStorage.removeItem(draftKeyOf(key));
  } catch {
    // private window: the draft lasts this visit
  }
}

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

function readAs(file: Blob, how: "base64" | "text"): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    r.onload = () => {
      const out = String(r.result ?? "");
      resolve(how === "base64" ? out.slice(out.indexOf(",") + 1) : out);
    };
    if (how === "base64") r.readAsDataURL(file);
    else r.readAsText(file);
  });
}

/** Turn a picked, pasted or dropped file into something the agent can read, or say why not. */
/** An attachment's base64 back as a file (a voice message put back in the box). */
function fromBase64(data: string, type: string): Blob {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type });
}

async function toPending(file: File, agent: string): Promise<Pending> {
  const name = file.name || (file.type.startsWith("image/") ? "pasted image" : "file");
  const id = Math.random().toString(36).slice(2);
  if (isPicture(file)) {
    // Any size and most kinds: made small enough for Claude here, keeping what it can see.
    let made;
    try {
      made = await shrinkImage(file);
    } catch (err) {
      throw new Error(`${name} ${err instanceof Error ? err.message : "can't be opened here"}.`, { cause: err });
    }
    return {
      id,
      kind: "image",
      name: made.from ? made.name : name,
      mediaType: made.type,
      data: await readAs(made.blob, "base64"),
      size: made.blob.size,
      url: URL.createObjectURL(made.blob),
      shrunkFrom: made.from?.bytes,
    };
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(name)) {
    if (file.size > LIMIT.pdf) throw new Error(`${name} is over 20 MB.`);
    return { id, kind: "pdf", name, mediaType: "application/pdf", data: await readAs(file, "base64"), size: file.size };
  }
  if (file.type.startsWith("image/")) throw new Error(`${name}: ${agent} can't read this kind of picture.`);
  // Claude can't hear: Resonant listens on the machine and sends Claude what it heard.
  if (file.type.startsWith("audio/") || AUDIO_EXT.test(name)) {
    if (file.size > LIMIT.audio) throw new Error(`${name} is over 15 MB. Save it in the project and ask ${agent} to listen to it there.`);
    return { id, kind: "audio", name, mediaType: file.type || "audio/mpeg", data: await readAs(file, "base64"), size: file.size };
  }
  const texty = file.type.startsWith("text/") || /json|xml|javascript|typescript|yaml|toml|x-sh/.test(file.type) || TEXT_EXT.test(name);
  if (file.size > LIMIT.text) {
    throw new Error(texty ? `${name} is over 512 KB. Mention it with @ instead, so ${agent} reads it from disk.` : `${agent} can't read ${name}.`);
  }
  const text = await readAs(file, "text");
  if (!texty && (text.includes("\u0000") || text.includes("�"))) throw new Error(`${agent} can't read ${name}.`);
  return { id, kind: "text", name, mediaType: "text/plain", data: text, size: file.size };
}

/** Let go of a file's preview and playback links. */
function forget(f: Pending) {
  if (f.url) URL.revokeObjectURL(f.url);
  if (f.recorded) URL.revokeObjectURL(f.recorded.url);
}

/** A recorded voice message waiting to go: play it back first, or take it off. */
/** How a recording went, for the server (and Claude): only what's worth saying. */
function takeFields(take: VoiceTake | undefined): Pick<Attachment, "ranFor" | "micEnded" | "rescued"> {
  if (!take) return {};
  return {
    ranFor: take.ranFor,
    ...(take.micEnded ? { micEnded: true } : {}),
    ...(take.rescued !== undefined ? { rescued: take.rescued } : {}),
  };
}

function VoiceChip({ file, onRemove }: { file: Pending & { recorded: { seconds: number; url: string } }; onRemove: () => void }) {
  const el = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const len = file.recorded.seconds;
  return (
    <li className="attachment audio voice" title={`Voice message, ${clockOf(len)}`}>
      <button
        type="button"
        className="voice-play"
        aria-label={playing ? "Pause the voice message" : "Play the voice message"}
        onClick={() => {
          const a = el.current;
          if (!a) return;
          if (a.paused) void a.play().catch(() => setPlaying(false));
          else a.pause();
        }}
      >
        {playing ? <Pause size={13} strokeWidth={2} fill="currentColor" aria-hidden="true" /> : <Play size={13} strokeWidth={2} fill="currentColor" aria-hidden="true" />}
      </button>
      <span className="attachment-name">
        Voice message
        <span className="voice-len">{playing || pos > 0 ? `${clockOf(pos)} / ${clockOf(len)}` : clockOf(len)}</span>
      </span>
      <audio
        ref={el}
        src={file.recorded.url}
        preload="metadata"
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setPos(0);
        }}
      />
      <button type="button" className="attachment-x" aria-label="Remove the voice message" onClick={onRemove}>
        <X size={12} strokeWidth={2} aria-hidden="true" />
      </button>
    </li>
  );
}

export function Composer(props: Props) {
  const agent = useAgentName();
  const {
    draftKey,
    machine = LOCAL,
    cwd,
    connected,
    working = false,
    blocked = null,
    starting = false,
    commands,
    settings,
    mode,
    queue = [],
  } = props;

  // The draft belongs to one session: switching sessions swaps it.
  const [draft, setDraft] = useState(() => ({ key: draftKey, text: readDraft(draftKey) }));
  if (draft.key !== draftKey) setDraft({ key: draftKey, text: readDraft(draftKey) });
  const text = draft.key === draftKey ? draft.text : "";
  const setText = (next: string | ((prev: string) => string)) =>
    setDraft((d) => ({ key: d.key, text: typeof next === "function" ? next(d.text) : next }));
  useEffect(() => {
    const t = window.setTimeout(() => writeDraft(draft.key, draft.text), 250);
    return () => window.clearTimeout(t);
  }, [draft]);

  const [files, setFiles] = useState<Pending[]>([]);
  const [note, setNote] = useState("");
  const [dragging, setDragging] = useState(false);
  const [caret, setCaret] = useState(0);
  const [pickerRequest, setPickerRequest] = useState(0);
  const [modeRequest, setModeRequest] = useState(0);
  // The command palette's "Choose model" and "Choose permission mode".
  useEffect(() => {
    if (!props.openPicker) return;
    if (props.openPicker.which === "model") setPickerRequest((n) => n + 1);
    else setModeRequest((n) => n + 1);
  }, [props.openPicker]);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // Picking Reply on a message puts the caret here, ready to write.
  const replyUuid = props.replyTo?.uuid;
  useEffect(() => {
    if (replyUuid) textarea.current?.focus();
  }, [replyUuid]);
  const fileInput = useRef<HTMLInputElement>(null);
  const caretAfter = useRef<number | null>(null);
  const models = useModels(machine);

  // Files belong to the draft too, but only for this visit.
  useEffect(() => {
    setFiles((list) => {
      for (const f of list) forget(f);
      return [];
    });
    setNote("");
    voice.cancel();
  }, [draftKey]);

  // The side panel's Preview put something here: a picked element, a marked-up picture, errors.
  useEffect(() => {
    const items = props.incoming?.items;
    if (!items?.length) return;
    setNote("");
    setFiles((prev) => {
      const room = MAX_FILES - prev.length;
      if (room < items.length) setNote(`Attach up to ${MAX_FILES} files at a time.`);
      const added = items.slice(0, Math.max(0, room)).map(
        (it): Pending => ({
          ...it.attachment,
          id: Math.random().toString(36).slice(2),
          size: it.attachment.data.length,
          url: it.thumb,
          context: it.label ? { label: it.label, extra: it.extra ?? [], icon: it.icon } : undefined,
        }),
      );
      return [...prev, ...added];
    });
    textarea.current?.focus();
  }, [props.incoming?.at]);

  useEffect(() => {
    if (!props.restore) return;
    const back = props.restore.text;
    setText((prev) => [back, prev].filter((s) => s.trim()).join("\n\n"));
    const files = props.restore.files ?? [];
    if (files.length) {
      setFiles((prev) => [
        ...prev,
        ...files.slice(0, Math.max(0, MAX_FILES - prev.length)).map((f) => ({
          ...f,
          id: newId(),
          size: Math.round((f.data.length * 3) / 4),
          ...(f.kind === "gif" ? { url: gifsIn([f]).map((g) => g.still ?? g.url)[0] } : {}),
          ...(f.kind === "image" ? { url: `data:${f.mediaType};base64,${f.data}` } : {}),
          // A voice message comes back as one, to play and send again.
          ...(f.voice ? { recorded: { seconds: f.seconds ?? 0, url: URL.createObjectURL(fromBase64(f.data, f.mediaType)) } } : {}),
        })),
      ]);
    }
    textarea.current?.focus();
    // Only a new restore (a new `at`) puts text back.
  }, [props.restore?.at]);

  useEffect(() => {
    if (!props.replace) return;
    setText(props.replace.text);
    textarea.current?.focus();
  }, [props.replace?.at]);

  const slashCommands = useMemo(() => withClientCommands(commands, Boolean(props.onAside)), [commands, props.onAside]);
  const slash = useSlashMenu(text, slashCommands);
  const mention = useMentionMenu(text, caret, cwd, machine, props.agents);
  useEffect(() => {
    if (slash.open || mention.open) props.onWantCommands?.();
  }, [slash.open, mention.open]);

  const addFiles = async (list: File[]) => {
    if (!list.length) return;
    setNote("");
    const room = MAX_FILES - files.length;
    if (room <= 0) return setNote(`Attach up to ${MAX_FILES} files at a time.`);
    const taking = list.slice(0, room);
    // A picture shows straight away, saying it's being made ready, and fills in when it is:
    // a big photo can take a moment on a phone, and should never look like it didn't attach.
    const slots = taking.map((f): Pending | null =>
      isPicture(f) ? { id: newId(), kind: "image", name: f.name || "pasted image", mediaType: "", data: "", size: f.size, busy: "Getting it ready" } : null,
    );
    const early = slots.filter((x): x is Pending => x !== null);
    if (early.length) setFiles((prev) => [...prev, ...early]);
    textarea.current?.focus();
    const results = await Promise.allSettled(taking.map((f) => toPending(f, agent)));
    const ok: Pending[] = [];
    const bad: string[] = [];
    const done = new Map<string, Pending | null>();
    results.forEach((r, i) => {
      const slot = slots[i];
      if (r.status === "fulfilled") {
        if (slot) done.set(slot.id, r.value);
        else ok.push(r.value);
      } else {
        bad.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
        if (slot) done.set(slot.id, null);
      }
    });
    if (list.length > room) bad.push(`Attach up to ${MAX_FILES} files at a time.`);
    setFiles((prev) => {
      const next = prev.flatMap((f) => {
        if (!done.has(f.id)) return [f];
        const made = done.get(f.id);
        return made ? [{ ...made, id: f.id }] : [];
      });
      // Taken off while it was being made ready: let go of what it made.
      for (const [id, made] of done) if (made && !prev.some((f) => f.id === id)) forget(made);
      return [...next, ...ok];
    });
    if (bad.length) setNote(bad.join(" "));
  };
  // The GIF button: what's picked joins the files, to send with words or on its own.
  const gifKey = useGifKey(machine);
  const [gifsOpen, setGifsOpen] = useState(false);
  useEffect(() => setGifsOpen(false), [draftKey, gifKey]);
  const closeGifs = useCallback(() => {
    setGifsOpen(false);
    if (!isTouch()) textarea.current?.focus();
  }, []);
  const addGif = (gif: Gif) => {
    closeGifs();
    if (files.length >= MAX_FILES) return setNote(`Attach up to ${MAX_FILES} files at a time.`);
    setNote("");
    const data = JSON.stringify(gif);
    setFiles((prev) => [...prev, { id: newId(), kind: "gif", name: gif.title, mediaType: "image/gif", data, size: data.length, url: gif.still ?? gif.url }]);
  };
  const removeFile = (id: string) =>
    setFiles((list) =>
      list.filter((f) => {
        if (f.id === id) forget(f);
        return f.id !== id;
      }),
    );

  // The microphone: a finished recording joins the attached files as a voice message, and
  // Send while recording finishes it and sends it in one go.
  const sendWhenRecorded = useRef(false);
  const [sendNow, setSendNow] = useState(0);
  const voice = useVoiceRecorder({
    onDone: (file, seconds, peaks, take) => {
      void (async () => {
        try {
          const p = await toPending(file, agent);
          p.recorded = { seconds, url: URL.createObjectURL(file), peaks, take };
          // The microphone stopped by itself, or the recording came out short: say so.
          const said = takeNote(take, seconds);
          if (said) setNote(said);
          setFiles((prev) => (prev.length >= MAX_FILES ? (forget(p), prev) : [...prev, p]));
          if (sendWhenRecorded.current) setSendNow((n) => n + 1);
        } catch (err) {
          setNote(err instanceof Error ? err.message : String(err));
        } finally {
          sendWhenRecorded.current = false;
        }
      })();
    },
    onError: (message) => {
      sendWhenRecorded.current = false;
      setNote(message);
    },
  });
  const recording = voice.phase !== "idle";
  useEffect(() => {
    if (sendNow) submit();
  }, [sendNow]);
  // Send pressed while a picture was being made ready: it goes once every picture is.
  // What's in the box then is what goes, words added meanwhile too.
  const [sendWhenReady, setSendWhenReady] = useState<{ when?: "steer" | "queue" } | null>(null);
  const readying = files.some((f) => f.busy);
  useEffect(() => {
    if (!sendWhenReady || readying) return;
    if (!files.length && !text.trim()) return setSendWhenReady(null);
    submit(text, sendWhenReady.when);
  }, [sendWhenReady, readying]);
  // Another session's box: nothing carries over to send there.
  useEffect(() => setSendWhenReady(null), [draftKey]);
  // Esc throws a recording away (as T3 Code's voice input does).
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
  const startRecording = () => {
    setNote("");
    if (files.length >= MAX_FILES) return setNote(`Attach up to ${MAX_FILES} files at a time.`);
    voice.start();
  };

  /** /model and /effort change the pickers here, so the box and the session agree. */
  const clientCommand = (line: string): boolean | "keep" => {
    const btw = /^\/btw(?:\s+([\s\S]*))?$/i.exec(line);
    if (btw && props.onAside) {
      const question = (btw[1] ?? "").trim();
      if (!question) {
        setNote("Type a question after /btw. It's answered here and stays out of the conversation.");
        return "keep";
      }
      props.onAside(question);
      setNote("");
      return true;
    }
    const m = /^\/(model|effort)(?:\s+(\S+))?\s*$/i.exec(line);
    if (!m) return false;
    const [, cmd, arg] = m;
    if (!arg) {
      setPickerRequest((n) => n + 1);
      return true;
    }
    const want = arg.toLowerCase();
    if (cmd.toLowerCase() === "effort") {
      if (!EFFORTS.includes(want as Effort)) return false;
      props.onSettings({ ...settings, effort: want as Effort });
      setNote(`Effort set to ${want} from your next message.`);
      return true;
    }
    const model = models?.models.find(
      (x) => x.value.toLowerCase() === want || x.displayName.toLowerCase() === want || x.description.toLowerCase().startsWith(want),
    );
    if (!model) return false;
    props.onSettings({ ...settings, model: model.value === models?.defaults.model ? undefined : model.value });
    setNote(`Model set to ${model.displayName} from your next message.`);
    return true;
  };

  const offlineOk = !connected && Boolean(props.sendsOffline);
  const canSend = (connected || offlineOk) && !blocked && !starting;
  const submit = (line: string = text, when?: "steer" | "queue") => {
    if (!line.trim() && !files.length) return;
    // A picture still being made ready: Send now means send as soon as it is.
    if (files.some((f) => f.busy)) {
      if (canSend && line === text) setSendWhenReady({ when });
      return;
    }
    setSendWhenReady(null);
    const handled = files.length ? false : clientCommand(line.trim());
    if (handled) {
      if (handled !== "keep") setText("");
      else textarea.current?.focus();
      return;
    }
    if (!canSend) return;
    const reply = line.trimStart().startsWith("/") ? undefined : (props.replyTo ?? undefined);
    const sent = props.onSend({
      text: line,
      attachments: files.flatMap(({ kind, name, mediaType, data, recorded, context }) => [
        { kind, name, mediaType, data, ...(recorded ? { voice: true, seconds: recorded.seconds, ...takeFields(recorded.take) } : {}) },
        ...(context?.extra ?? []),
      ]),
      when: working ? (when ?? "steer") : undefined,
      replyTo: reply,
      peaks: files.find((f) => f.recorded?.peaks?.length)?.recorded?.peaks,
    });
    if (!sent) return;
    if (reply) props.onClearReply?.();
    setNote("");
    if (line === text) setText("");
    for (const f of files) forget(f);
    setFiles([]);
  };

  const pickCommand: PickHandler = (command, run) => {
    const line = `/${command.name}`;
    if (run) {
      setText("");
      submit(line);
      return;
    }
    setText(`${line} `);
    textarea.current?.focus();
  };

  const pickFile: MentionPick = (f) => {
    const token = mention.token;
    if (!token) return;
    const insert = mentionText(f.path, f.dir, f.agent);
    const next = text.slice(0, token.start) + insert + text.slice(caret);
    const at = token.start + insert.length;
    setText(next);
    setCaret(at);
    caretAfter.current = at;
  };
  // Put the caret after an inserted mention as soon as the new text is on screen.
  useLayoutEffect(() => {
    const at = caretAfter.current;
    const el = textarea.current;
    if (at === null || !el) return;
    caretAfter.current = null;
    el.focus();
    el.setSelectionRange(at, at);
  }, [text]);

  // Ctrl+Shift+V was pressed just now: the paste that follows goes in as text, however big.
  const pasteAsText = useRef(0);
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const list = [...e.clipboardData.files];
    if (list.length) {
      e.preventDefault();
      void addFiles(list);
      return;
    }
    const asText = Date.now() < pasteAsText.current;
    pasteAsText.current = 0;
    const pasted = e.clipboardData.getData("text/plain");
    if (!pasteGoesAsFile(pasted, asText)) return;
    e.preventDefault();
    if (byteLength(pasted) > PASTE_MAX_BYTES) {
      setNote(`That paste is over 512 KB. Save it in a file and mention it with @, so ${agent} reads it from disk.`);
      return;
    }
    if (files.length >= MAX_FILES) return setNote(`Attach up to ${MAX_FILES} files at a time.`);
    const name = pastedName(files.map((f) => f.name));
    const id = Math.random().toString(36).slice(2);
    setFiles((prev) => [...prev, { id, kind: "text", name, mediaType: "text/plain", data: pasted, size: byteLength(pasted), pasted: pasteSize(pasted) }]);
    setNote(phone ? `Big paste kept as ${name}.` : `Big paste kept as ${name}. ${isMac ? "Cmd" : "Ctrl"}+Shift+V pastes as text.`);
  };
  /** A pasted-text file back into the box, where the caret is. */
  const putInBox = (f: Pending) => {
    removeFile(f.id);
    const el = textarea.current;
    const at = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? at;
    setText(text.slice(0, at) + f.data + text.slice(end));
    caretAfter.current = at + f.data.length;
    setNote("");
  };
  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");

  const showSend = !working || Boolean(text.trim() || files.length);
  // A phone's Return key makes a new line (the send button sends), so the working hint
  // doesn't talk about Enter there (mobile pass).
  const phone = isPhone() && isTouch();
  const placeholder = working
    ? phone
      ? `${agent} is working. Send now, or tap the clock for after this turn.`
      : `${agent} is working. Enter sends now, ${isMac ? "⌘" : "Ctrl"}+Enter after this turn.`
    : props.placeholder;
  const waitingToSend = Boolean(sendWhenReady && readying);
  const sendTitle = waitingToSend
    ? "Sends as soon as the picture is ready"
    : offlineOk
    ? "Send when Resonant is back: it waits on this device"
    : !connected
    ? "Connecting…"
    : blocked
      ? blocked
      : starting
        ? "Starting…"
        : working
          ? `Send now: ${agent} reads it at its next step`
          : (props.sendLabel ?? "Send");
  const comboProps = mention.inputProps ?? slash.inputProps;

  return (
    <form
      className={`composer ${props.attached ? "attached" : ""} ${dragging ? "dragging" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      <SlashMenu menu={slash} loading={commands === null} onPick={pickCommand} />
      <MentionMenu menu={mention} onPick={pickFile} />
      {gifsOpen && gifKey && <GifPicker gifKey={gifKey} onPick={addGif} onClose={closeGifs} />}
      {queue.length > 0 && (
        <ul className="queue-list" aria-label="Waiting to go in">
          {queue.map((q) => (
            <li key={q.id} className={`queue-item ${q.when}`}>
              {q.when === "steer" ? (
                <CornerDownRight size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Clock3 size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span className="queue-when">{q.when === "steer" ? "At the next step" : "After this turn"}</span>
              <span className="queue-text">{q.text.trim() || `${q.files} ${q.files === 1 ? "file" : "files"}`}</span>
              {q.when === "queue" && props.onUnqueue && (
                <span className="queue-acts">
                  <button
                    type="button"
                    className="btn icon xs muted"
                    aria-label="Edit this message"
                    title="Edit: take it back into the box"
                    onClick={() => {
                      props.onUnqueue!(q.id);
                      setText((prev) => [q.text, prev].filter((s) => s.trim()).join("\n\n"));
                      textarea.current?.focus();
                    }}
                  >
                    <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  <button type="button" className="btn icon xs muted" aria-label="Don't send this message" title="Don't send" onClick={() => props.onUnqueue!(q.id)}>
                    <X size={14} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <ul className="attachments" aria-label="Attached files">
          {files.map((f) =>
            f.recorded ? (
              <VoiceChip key={f.id} file={f as Pending & { recorded: { seconds: number; url: string } }} onRemove={() => removeFile(f.id)} />
            ) : (
            <li
              key={f.id}
              className={`attachment ${f.context ? `context ${f.context.icon ?? ""}` : `${f.kind} ${f.pasted ? "pasted" : ""} ${f.busy ? "busy" : ""}`}`}
              title={f.context ? f.context.label : f.shrunkFrom ? `${f.name}, made smaller for ${agent}: ${sizeOf(f.shrunkFrom)} to ${sizeOf(f.size)}` : f.name}
            >
              {f.context ? (
                <>
                  {f.url ? (
                    <img src={f.url} alt="" />
                  ) : f.context.icon === "error" ? (
                    <CircleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Crosshair size={16} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span className="attachment-name">{f.context.label}</span>
                </>
              ) : f.pasted ? (
                <>
                  <FileText size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="attachment-meta">
                    <span className="attachment-name">Pasted text</span>
                    <span className="attachment-size">{f.pasted}</span>
                  </span>
                  <button type="button" className="attachment-inline" onClick={() => putInBox(f)} title="Put the text in the message box instead">
                    Paste as text
                  </button>
                </>
              ) : f.busy ? (
                <>
                  <span className="attachment-busy" aria-hidden="true">
                    <LoaderCircle className="spin" size={16} strokeWidth={1.75} />
                  </span>
                  <span className="attachment-meta">
                    <span className="attachment-name">{f.name}</span>
                    <span className="attachment-size" role="status">
                      {f.busy}… {sizeOf(f.size)}
                    </span>
                  </span>
                </>
              ) : f.url ? (
                <img src={f.url} alt="" referrerPolicy="no-referrer" />
              ) : f.kind === "audio" ? (
                <AudioLines size={16} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <FileText size={16} strokeWidth={1.75} aria-hidden="true" />
              )}
              {!f.url && !f.context && !f.pasted && !f.busy && <span className="attachment-name">{f.name}</span>}
              <button type="button" className="attachment-x" aria-label={`Remove ${f.context?.label ?? f.name}`} onClick={() => removeFile(f.id)}>
                <X size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </li>
            ),
          )}
        </ul>
      )}
      {props.replyTo && (
        <div className={`reply-strip ${props.replyTo.role === "user" ? "own" : ""} ${props.replyTo.part ? "part" : ""}`}>
          <Reply size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="reply-who">{props.replyTo.role === "user" ? "Replying to yourself" : `Replying to ${agent}`}</span>
          <span className="reply-text">{props.replyTo.part ? `“${props.replyTo.text}”` : props.replyTo.text}</span>
          <button type="button" className="btn icon xs muted" aria-label="Don't reply to this message" title="Don't reply (Esc)" onClick={() => props.onClearReply?.()}>
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
      {note && (
        <p className="composer-note" role="status">
          {note}
        </p>
      )}
      <label>
        <span className="sr-only">{props.label}</span>
        <textarea
          ref={textarea}
          {...slash.inputProps}
          {...comboProps}
          rows={props.rows ?? 2}
          enterKeyHint={phone ? "enter" : "send"}
          autoFocus={props.autoFocus}
          value={text}
          placeholder={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (isPasteAsText(e, isMac)) pasteAsText.current = Date.now() + 1000;
            if (mention.handleKey(e, pickFile)) return;
            if (slash.handleKey(e, pickCommand)) return;
            if (e.key === "Escape" && props.replyTo) {
              e.preventDefault();
              props.onClearReply?.();
              return;
            }
            if (e.key === "Tab" && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              props.onMode(nextMode(mode));
              return;
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !phone) {
              e.preventDefault();
              submit(text, working && (e.ctrlKey || e.metaKey) ? "queue" : "steer");
            }
          }}
        />
      </label>
      <div className="bar">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          accept="image/*,application/pdf,audio/*,text/*,.md,.json,.csv,.yaml,.yml,.toml,.ts,.tsx,.js,.jsx,.py,.sh,.ps1,.sql,.log,.xml,.html,.css"
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        {recording ? (
          <RecordingPill voice={voice} agent={agent} />
        ) : (
          <>
        <button
          type="button"
          className="btn icon sm muted"
          aria-label="Attach files"
          title="Attach images, PDFs, text or audio. Paste or drop works too."
          onClick={() => fileInput.current?.click()}
        >
          <Paperclip size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        {gifKey && (
          <button type="button" className="btn icon sm muted gif-btn" aria-label="Send a GIF" title="Send a GIF" aria-haspopup="dialog" aria-expanded={gifsOpen} onClick={() => setGifsOpen((v) => !v)}>
            <span aria-hidden="true">GIF</span>
          </button>
        )}
        <ModelPicker settings={settings} onChange={props.onSettings} machine={machine} openRequest={pickerRequest} />
        <ModePicker mode={mode} onChange={props.onMode} openRequest={modeRequest} />
          </>
        )}
        <span className="push">
          {!recording && !text && !files.length && !working && (
            <span className="composer-hint" aria-hidden="true">
              <kbd>/</kbd> commands <kbd>@</kbd> files
            </span>
          )}
          {!recording && canRecordVoice() && (
            <button
              type="button"
              className="btn icon sm muted mic"
              aria-label="Record a voice message"
              title="Record a voice message"
              onClick={startRecording}
            >
              <Mic size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          {working && props.onStop && (
            <button type="button" className="btn stop" aria-label="Stop" title="Stop" onClick={props.onStop}>
              <Square size={12} strokeWidth={0} fill="currentColor" aria-hidden="true" />
            </button>
          )}
          {!recording && working && props.onUnqueue && (text.trim() || files.length > 0) && (
            // After this turn (Ctrl+Enter on a keyboard): the touch way to queue, and a visible one.
            <button
              type="button"
              className="btn send later"
              aria-label="Send after this turn"
              title={phone ? "Send after this turn" : `Send after this turn (${isMac ? "⌘" : "Ctrl"}+Enter)`}
              disabled={!canSend}
              onClick={() => submit(text, "queue")}
            >
              <Clock3 size={15} strokeWidth={1.9} aria-hidden="true" />
            </button>
          )}
          {recording ? (
            // Send while recording: finish it and send it straight away.
            <button
              type="button"
              className="btn send"
              aria-label={working ? `Send the voice message now: ${agent} hears it at its next step` : "Send the voice message"}
              title={working ? `Send now: ${agent} hears it at its next step` : "Send the voice message"}
              disabled={!canSend || voice.phase !== "recording"}
              onClick={() => {
                sendWhenRecorded.current = true;
                voice.finish();
              }}
            >
              <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : showSend && (
            <button className="btn send" aria-label={sendTitle} title={sendTitle} disabled={!canSend || !(text.trim() || files.length)}>
              {(!connected && !offlineOk) || starting || waitingToSend ? (
                <LoaderCircle className="spin" size={16} strokeWidth={2} aria-hidden="true" />
              ) : (
                <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
              )}
            </button>
          )}
        </span>
      </div>
      {dragging && (
        <div className="drop-hint" aria-hidden="true">
          Drop files to attach them
        </div>
      )}
    </form>
  );
}
