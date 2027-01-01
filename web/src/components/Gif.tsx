import { useState } from "react";
import { ImageOff, Play } from "lucide-react";
import { cleanGif, gifOf, lessMotion, type Gif } from "../gifs";
import type { ToolItem } from "../transcript";
import type { Attachment } from "../../../server/protocol";
import "../gifs.css";

// A GIF in the conversation: just the picture, playing, with where it's from in small print. A tap
// pauses it on its first frame and plays it again. It loads from KLIPY itself, never from Resonant.

export function GifView({ gif }: { gif: Gif }) {
  const [playing, setPlaying] = useState(() => !(gif.still && lessMotion()));
  const [gone, setGone] = useState(false);
  if (gone) {
    return (
      <span className="gif-gone">
        <ImageOff size={14} strokeWidth={1.75} aria-hidden="true" />
        {gif.title} (this GIF can't be loaded)
      </span>
    );
  }
  const picture = (
    <img
      src={playing || !gif.still ? gif.url : gif.still}
      alt={gif.title}
      width={gif.w}
      height={gif.h}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setGone(true)}
    />
  );
  // Its own shape from the start, so nothing jumps when it loads.
  const shape = { aspectRatio: `${gif.w} / ${gif.h}`, width: `min(100%, 20rem, ${((18 * gif.w) / gif.h).toFixed(2)}rem)` };
  return (
    <figure className="gif">
      {gif.still ? (
        <button type="button" className="gif-play" style={shape} aria-label={`${playing ? "Pause" : "Play"} the GIF: ${gif.title}`} title={playing ? "Pause" : "Play"} onClick={() => setPlaying((p) => !p)}>
          {picture}
          {!playing && (
            <span className="gif-paused" aria-hidden="true">
              <Play size={18} strokeWidth={2} fill="currentColor" />
            </span>
          )}
        </button>
      ) : (
        <span className="gif-play" style={shape}>
          {picture}
        </span>
      )}
      <figcaption>via KLIPY</figcaption>
    </figure>
  );
}

/** A GIF the agent sent with its gif tool. */
export function GifBlock({ tool }: { tool: ToolItem }) {
  const gif = gifOf(tool);
  if (!gif) return null;
  const note = typeof tool.input.note === "string" ? tool.input.note.trim() : "";
  return (
    <div className="sent">
      <GifView gif={gif} />
      {note && <p className="sent-note">{note}</p>}
    </div>
  );
}

/** The GIFs in the person's message. */
export function SentGifs({ gifs }: { gifs: Gif[] }) {
  return (
    <div className="gifs-mine">
      {gifs.map((g, i) => (
        <GifView key={`${g.id}-${i}`} gif={g} />
      ))}
    </div>
  );
}

/** The GIFs among a message's attachments (the message box, a message on its way). */
export function gifsIn(files: readonly Attachment[]): Gif[] {
  return files.flatMap((f) => {
    if (f.kind !== "gif") return [];
    try {
      return cleanGif(JSON.parse(f.data)) ?? [];
    } catch {
      return [];
    }
  });
}
