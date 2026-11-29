// Pictures of any size: a photo or screenshot too big (in bytes or in pixels) for Claude, or in a
// kind Claude can't read (HEIC from an iPhone, AVIF, BMP), is redrawn here in the browser before
// it's attached, so it goes small and still looks as good to Claude as the original would.
//
// Why these choices:
// - Claude reads PNG, JPEG, GIF and WebP only, up to 5 MB each, and looks at a picture at most
//   2576 pixels on its long side (bigger ones are scaled down by the API anyway). So anything
//   larger is drawn at 2576 px: Claude sees exactly what it would have seen, for a fraction of
//   the bytes, and the phone uploads far less.
// - WebP at quality 90 keeps a photo looking the same as the JPEG it came from at about a third
//   of the size, and browsers that can make WebP do it in well under a second, even on a phone.
//   A screenshot first tries WebP's lossless mode, so text stays crisp, and only goes lossy if
//   that is still too big.
// - AVIF would be smaller again, but Claude can't read it, and no browser can make one without
//   a slow add-on (seconds per photo on a phone). Safari can't make WebP, so there pictures go
//   as JPEG at quality 90 (PNG when the picture has see-through parts and stays small enough).
// - A picture that's already fine (a kind Claude reads, at most 2576 px and 1.5 MB) is sent
//   untouched, so nothing is redrawn for no reason.

/** What Claude reads. */
export const READABLE = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** The longest side Claude looks at. */
export const MAX_EDGE = 2576;
/** Claude's limit for one picture is 5 MB; stay a little under it. */
export const MAX_BYTES = 5 * 1024 * 1024 - 64 * 1024;
/** A picture this small, Claude can read and not too big in pixels, goes as it is. */
const KEEP_BYTES = 1.5 * 1024 * 1024;
/** What a redrawn picture aims for: small to send, plenty for Claude to read every detail. */
const GOAL_BYTES = 2.5 * 1024 * 1024;
/** The most this will open at all (a 200 MB TIFF is a mistake, not a picture to send). */
const MAX_INPUT = 80 * 1024 * 1024;

const PICTURE_EXT = /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|jxl|ico)$/i;

/** A file that looks like a picture (by its type, or its name when the type is missing). */
export function isPicture(file: File): boolean {
  if (file.type === "image/svg+xml") return false;
  return file.type.startsWith("image/") || (!file.type && PICTURE_EXT.test(file.name));
}

export interface Shrunk {
  blob: Blob;
  type: string;
  name: string;
  width: number;
  height: number;
  /** The file as picked, when it was redrawn. */
  from?: { bytes: number; width: number; height: number; type: string };
}

interface Drawable {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function open(file: Blob): Promise<Drawable> {
  // createImageBitmap decodes away from the page and turns phone photos the right way up.
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  } catch {
    // Safari opens some kinds (HEIC) only through an <img>.
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("empty");
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("can't be opened here");
  }
}

let webp: boolean | undefined;
/** Can this browser make WebP? (Safari can't, and quietly makes a PNG instead.) */
function makesWebp(): boolean {
  if (webp === undefined) {
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      webp = c.toDataURL("image/webp").startsWith("data:image/webp");
    } catch {
      webp = false;
    }
  }
  return webp;
}

function encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("couldn't be redrawn"))), type, quality));
}

/** Any see-through pixel? (Only asked where the answer changes the kind: JPEG has none.) */
function seeThrough(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  const px = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < px.length; i += 4) if (px[i]! < 255) return true;
  return false;
}

const nameAs = (name: string, type: string) => {
  const ext = type === "image/webp" ? "webp" : type === "image/png" ? "png" : "jpg";
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, "") || "picture";
  return `${base}.${ext}`;
};

/** Frames of an animated GIF are lost when it's redrawn, so a GIF Claude can take goes as it is. */
const keepsAsIs = (file: File, w: number, h: number) =>
  READABLE.includes(file.type) && file.size <= MAX_BYTES && (file.type === "image/gif" || (file.size <= KEEP_BYTES && Math.max(w, h) <= MAX_EDGE));

/**
 * Make a picked picture ready for Claude: as it is when it already fits, otherwise redrawn at
 * up to 2576 px as WebP (or JPEG/PNG where WebP can't be made), under 5 MB.
 * Throws a short reason (to follow the file's name) when it can't be done.
 */
export async function shrinkImage(file: File): Promise<Shrunk> {
  if (file.size > MAX_INPUT) throw new Error("is over 80 MB, too big to open here");
  const pic = await open(file);
  try {
    const { width, height } = pic;
    if (keepsAsIs(file, width, height)) return { blob: file, type: file.type, name: file.name, width, height };

    const lossless = /png|gif|bmp|tiff|ico/.test(file.type) || /\.(png|gif|bmp|tiff?)$/i.test(file.name);
    let scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("couldn't be redrawn");
    const draw = (white = false) => {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (white) {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(pic.source, 0, 0, canvas.width, canvas.height);
    };
    draw();

    // Each try: a kind, its quality, and whether to lay the picture on white first (for JPEG).
    const tries: Array<{ type: string; quality?: number; white?: boolean }> = [];
    if (makesWebp()) {
      // Quality 1 is WebP's lossless mode in Chrome: a screenshot's text stays exact.
      if (lossless) tries.push({ type: "image/webp", quality: 1 });
      tries.push({ type: "image/webp", quality: 0.9 }, { type: "image/webp", quality: 0.82 });
    } else {
      const clear = lossless || /webp|avif|heic|heif/.test(file.type) ? seeThrough(ctx, canvas.width, canvas.height) : false;
      if (lossless || clear) tries.push({ type: "image/png" });
      // JPEG can't be see-through: lay the picture on white rather than let it go black.
      tries.push({ type: "image/jpeg", quality: 0.9, white: clear }, { type: "image/jpeg", quality: 0.82, white: clear });
    }

    let best: Blob | null = null;
    for (let round = 0; round < 4; round++) {
      let white = false;
      for (const t of tries) {
        if (Boolean(t.white) !== white) draw((white = Boolean(t.white)));
        const blob = await encode(canvas, t.type, t.quality);
        // Some browsers hand back a PNG when asked for a kind they can't make.
        if (blob.type !== t.type) continue;
        if (!best || blob.size < best.size) best = blob;
        if (blob.size <= GOAL_BYTES) break;
      }
      if (best && best.size <= MAX_BYTES) break;
      // Still too big: a little smaller each round (rare: a very busy picture).
      scale *= 0.8;
      draw();
      best = null;
    }
    if (!best || best.size > MAX_BYTES) throw new Error("couldn't be made small enough");
    // Redrawn but no smaller (a plain screenshot a little over 2576 px): the original is better.
    if (READABLE.includes(file.type) && file.size <= Math.min(best.size, MAX_BYTES)) return { blob: file, type: file.type, name: file.name, width, height };
    return {
      blob: best,
      type: best.type,
      name: nameAs(file.name || "picture", best.type),
      width: canvas.width,
      height: canvas.height,
      from: { bytes: file.size, width, height, type: file.type },
    };
  } finally {
    pic.close();
  }
}

/** "12.1 MB", "860 KB". */
export function sizeOf(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
