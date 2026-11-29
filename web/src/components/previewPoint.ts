import type { Attachment } from "../../../server/protocol";
import { LOCAL, apiBase } from "../api";
import type { ComposerItem } from "../workbench";

// Pointing at a page in Preview, for Claude: what the page reports when an element is picked
// (server/preview.ts adds the picker to every page), a picture of it from Resonant's headless
// browser (POST /api/preview/shot), and how each becomes something in the message box.

/** The page's size, scroll and colour scheme, as it reports them. */
export interface PageView {
  w: number;
  h: number;
  sx: number;
  sy: number;
  dark: boolean;
}

/** What the page sends when something is picked. */
export interface Picked {
  selector: string;
  tag: string;
  text: string;
  html: string;
  styles: string;
  component: string | null;
  rect: { x: number; y: number; w: number; h: number };
  view: PageView;
  path: string;
  title: string;
}

export interface Shot {
  data: string;
  mediaType: string;
  /** In the page's own pixels; the picture is twice that. */
  width: number;
  height: number;
}

export async function takeShot(body: Record<string, unknown>): Promise<Shot> {
  const r = await fetch(`${apiBase(LOCAL)}/preview/shot`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as Partial<Shot> & { error?: string };
  if (!r.ok || !j.data) throw new Error(j.error || `The picture failed (${r.status}).`);
  return j as Shot;
}

/** A short name for the element: its tag with an id or a class or two. */
export function shortName(p: Pick<Picked, "selector" | "tag">): string {
  const last = p.selector.split(" > ").pop() ?? p.tag;
  return last.replace(/:nth-of-type\(\d+\)$/, "") || p.tag;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What Claude reads about a picked element. */
export function elementText(p: Picked, where: string): string {
  const r = p.rect;
  const lines = [
    "An element I picked in Resonant's Preview tab.",
    `page: ${where}${p.title ? ` ("${clip(p.title, 80)}")` : ""}`,
    `selector: ${p.selector}`,
    ...(p.component ? [`component: ${p.component}`] : []),
    `tag: ${p.tag}`,
    ...(p.text ? [`text: ${clip(p.text, 300)}`] : []),
    `size: ${Math.round(r.w)}×${Math.round(r.h)} at ${Math.round(r.x)},${Math.round(r.y)} in a ${p.view.w}×${p.view.h} view${p.view.sx || p.view.sy ? ` scrolled to ${Math.round(p.view.sx)},${Math.round(p.view.sy)}` : ""}, ${p.view.dark ? "dark" : "light"} colour scheme`,
    ...(p.styles ? [`styles: ${p.styles}`] : []),
    "html:",
    p.html,
  ];
  return lines.join("\n");
}

const textDoc = (name: string, data: string): Attachment => ({ kind: "text", name, mediaType: "text/plain", data });

export function elementItem(p: Picked, where: string, shot: Shot | null): ComposerItem {
  const name = shortName(p);
  const doc = textDoc(`Element ${clip(name, 60)} on ${clip(where, 80)}`, elementText(p, where));
  if (!shot) return { attachment: doc, label: name, icon: "element" };
  const image: Attachment = { kind: "image", name: `${clip(name, 60)}.jpg`, mediaType: shot.mediaType, data: shot.data };
  return { attachment: image, extra: [doc], label: name, thumb: `data:${shot.mediaType};base64,${shot.data}` };
}

export function markupItem(jpegDataUrl: string, where: string): ComposerItem {
  const data = jpegDataUrl.slice(jpegDataUrl.indexOf(",") + 1);
  const path = where.replace(/^[^/]*/, "") || "/";
  return {
    attachment: { kind: "image", name: "Marked-up page.jpg", mediaType: "image/jpeg", data },
    extra: [
      textDoc(`Mark-up of ${clip(where, 80)}`, `A picture of ${where} from Resonant's Preview tab, with my marks on it (boxes, arrows and lines in orange-red).`),
    ],
    label: path === "/" ? "Marked-up page" : `Marked-up ${clip(path, 24)}`,
    thumb: jpegDataUrl,
  };
}

export function errorsItem(errors: string[], where: string): ComposerItem {
  const n = errors.length;
  return {
    attachment: textDoc(
      `${n} ${n === 1 ? "error" : "errors"} in the preview of ${clip(where, 80)}`,
      [`Errors the page at ${where} reported in Resonant's Preview tab:`, ...errors.map((e) => `- ${e}`)].join("\n"),
    ),
    label: `${n} page ${n === 1 ? "error" : "errors"}`,
    icon: "error",
  };
}
