// Files Claude sent with the send_file tool (server/sent-files.ts). The tool's result ends with a
// line the page reads the card from; the file itself is served at /api/sent/<id>/<name>.

import { kindOf, type SentRef } from "../../server/sent-ref";

export * from "../../server/sent-ref";

/** "PDF", "ZIP", "MP3": the extension, or a word for the kind when there's none. */
export function typeLabel(f: Pick<SentRef, "name" | "mime">): string {
  const ext = /\.([a-z0-9]{1,6})$/i.exec(f.name)?.[1];
  if (ext) return ext.toUpperCase();
  const k = kindOf(f.mime);
  return k === "other" ? "File" : k[0].toUpperCase() + k.slice(1);
}

export function formatBytes(n: number): string {
  if (!n) return "";
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Pictures attached to a message (data: URLs) as files the viewer can show: "Picture 1.png" and so on. */
export function attachedPictures(images: string[]): SentRef[] {
  return images.map((src, i) => {
    const mime = /^data:([^;,]+)/.exec(src)?.[1] ?? "image/png";
    const ext = { "image/jpeg": "jpg", "image/svg+xml": "svg" }[mime] ?? mime.split("/")[1] ?? "png";
    const data = src.slice(src.indexOf(",") + 1);
    const bytes = src.startsWith("data:") && /;base64,/.test(src.slice(0, 64)) ? Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) : 0;
    return { id: `picture-${i}`, name: images.length > 1 ? `Picture ${i + 1}.${ext}` : `Picture.${ext}`, mime, bytes, src };
  });
}
