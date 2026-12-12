import { useRef, useState } from "react";
import { ImageIcon } from "lucide-react";
import { sessionApiBase, type Backdrop, type BackdropStrength } from "./api";
import { requestError } from "./httpError";
import { isPicture, shrinkImage } from "./shrinkImage";
import { useThumb } from "./components/ui/thumb";
import { useAgentName } from "./agent";

// A conversation's background picture: drawn behind the chat (BackdropLayer), and chosen,
// softened or taken away in Session details (BackdropRow). The agent can set it too, with its
// background tool; the machine running the session keeps it and tells every page on it.

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw requestError(res.status, body);
  return body as T;
}

const url = (sessionId: string) => `${sessionApiBase(sessionId)}/sessions/${encodeURIComponent(sessionId)}/backdrop`;

export const backdropApi = {
  /** The picture, shrunk in the browser first, so a phone photo goes up small. */
  async set(sessionId: string, file: File): Promise<Backdrop> {
    if (!isPicture(file)) throw new Error(`${file.name} isn't a picture.`);
    const shrunk = await shrinkImage(file).catch((err: Error) => {
      throw new Error(`${file.name} ${err.message}.`);
    });
    const res = await fetch(`${url(sessionId)}?${new URLSearchParams({ name: shrunk.name })}`, { method: "PUT", headers: { "Content-Type": shrunk.type }, body: shrunk.blob });
    return (await json<{ backdrop: Backdrop }>(res)).backdrop;
  },
  strength: (sessionId: string, strength: BackdropStrength) =>
    fetch(url(sessionId), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ strength }) }).then((r) => json<{ backdrop: Backdrop }>(r)),
  remove: (sessionId: string) => fetch(url(sessionId), { method: "DELETE" }).then((r) => json<{ backdrop: null }>(r)),
};

export const backdropSrc = (sessionId: string, b: Backdrop) => `${sessionApiBase(sessionId)}/backdrops/${b.file}`;

/** The picture behind the conversation, with a veil in the page's own colour so words stay readable. */
export function BackdropLayer({ sessionId, backdrop }: { sessionId: string; backdrop: Backdrop | null }) {
  if (!backdrop) return null;
  return (
    <div className={`backdrop bd-${backdrop.strength}`} aria-hidden="true">
      <div className="bd-pic" style={{ backgroundImage: `url("${backdropSrc(sessionId, backdrop)}")` }} />
      <div className="bd-veil" />
    </div>
  );
}

const STRENGTHS: [BackdropStrength, string, string][] = [
  ["faint", "Faint", "Barely there, words read as on a plain page"],
  ["soft", "Soft", "Softened behind the words"],
  ["clear", "Clear", "More of the picture shows"],
];

/** Session details › Background: choose a picture, how strongly it shows, or take it away. */
export function BackdropRow({ sessionId, backdrop, onChange }: { sessionId: string; backdrop: Backdrop | null; onChange: (b: Backdrop | null) => void }) {
  const agent = useAgentName();
  const input = useRef<HTMLInputElement>(null);
  const thumb = useThumb<HTMLDivElement>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = (job: () => Promise<Backdrop | null>) => {
    setBusy(true);
    setError("");
    job()
      .then(onChange)
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };
  const pick = () => input.current?.click();

  return (
    <div className="d-bd">
      <div className="d-row static">
        {backdrop ? (
          <span className="d-bd-thumb" style={{ backgroundImage: `url("${backdropSrc(sessionId, backdrop)}")` }} aria-hidden="true" />
        ) : (
          <ImageIcon size={16} strokeWidth={1.75} aria-hidden="true" />
        )}
        <span className="d-main" title={backdrop ? `${backdrop.name}, set by ${backdrop.by === "agent" ? agent : "you"}` : undefined}>
          Background
        </span>
        <span className="end d-export-btns">
          <button type="button" className="btn xs" disabled={busy} onClick={pick} aria-label={busy ? undefined : backdrop ? "Change the background picture" : "Choose a background picture"}>
            {busy ? "Setting…" : backdrop ? "Change" : "Choose picture"}
          </button>
          {backdrop && (
            <button type="button" className="btn xs" disabled={busy} onClick={() => run(() => backdropApi.remove(sessionId).then(() => null))} aria-label="Remove the background picture">
              Remove
            </button>
          )}
        </span>
      </div>
      {backdrop && (
        <div className="d-bd-strength">
          <div className="seg" role="radiogroup" aria-label="How much of the picture shows" ref={thumb}>
            {STRENGTHS.map(([key, label, tip]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={backdrop.strength === key}
                data-tip={tip}
                onClick={() => backdrop.strength !== key && (onChange({ ...backdrop, strength: key }), run(() => backdropApi.strength(sessionId, key).then((r) => r.backdrop)))}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && <p className="d-error">{error}</p>}
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) run(() => backdropApi.set(sessionId, file));
        }}
      />
    </div>
  );
}
