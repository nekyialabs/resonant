import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ConsoleMessage, Page, Request, Response } from "playwright-core";
import { config } from "./config.js";
import { withBrowser } from "./browser.js";
import { artifactDocument } from "./artifact-theme.js";
import { checkAddress, isPreviewListening, mintTicket } from "./preview.js";

// Claude's preview check (T3 Code's html_preview, done Clod's way): render a page in a
// headless browser on this computer and hand back a screenshot plus what went wrong
// (console errors and warnings, uncaught exceptions, failed requests). The same pages the
// Preview tab shows: a dev server here, an HTML file in the session's folder, or an HTML
// string such as an artifact before it's shown.

export interface CheckInput {
  url?: string;
  file?: string;
  html?: string;
  /** Wrap `html` in Clod's artifact theme and fonts, as the conversation would show it. */
  artifact?: boolean;
  device?: "desktop" | "phone";
  width?: number;
  height?: number;
  full_page?: boolean;
  color_scheme?: "dark" | "light";
  wait_ms?: number;
  /** Screenshot just this element. */
  selector?: string;
}

export interface CheckContext {
  cwd: string | null;
}

export interface CheckResult {
  text: string;
  image?: { data: string; mimeType: string };
  isError?: boolean;
}

const MAX_LIST = 20;
const NAV_TIMEOUT = 20_000;
const MAX_FULL_HEIGHT = 6000;

export async function runPreviewCheck(input: CheckInput, ctx: CheckContext): Promise<CheckResult> {
  const given = [input.url, input.file, input.html].filter((v) => typeof v === "string" && v.length > 0).length;
  if (given !== 1) return { text: "Give exactly one of url, file or html.", isError: true };

  // Work out where to go before starting a browser.
  let goto: string | null = null;
  let label = "";
  let setContent: string | null = null;
  if (input.url) {
    const checked = checkAddress(input.url);
    if (!checked.ok) return { text: checked.error, isError: true };
    // The browser runs on this computer, so the dev server is reached directly.
    goto = checked.url;
    label = checked.url;
  } else if (input.file) {
    if (!ctx.cwd) return { text: "This session has no folder, so there's no file to check.", isError: true };
    const resolved = await insideFolder(ctx.cwd, input.file);
    if (!resolved.ok) return { text: resolved.error, isError: true };
    label = resolved.rel;
    if (isPreviewListening()) {
      // Through the preview port, like the Preview tab: relative links, modules and fetches work.
      const root = await fs.promises.realpath(ctx.cwd);
      const ticket = mintTicket({ kind: "folder", sessionId: "check", root }, "/" + resolved.rel.split("/").map(encodeURIComponent).join("/"));
      goto = `http://127.0.0.1:${config.preview.port}/__clod/enter?t=${ticket}`;
    } else goto = pathToFileURL(resolved.full).href;
  } else {
    const html = String(input.html);
    const looksSvg = /^\s*<svg[\s>]/i.test(html);
    setContent = input.artifact ? artifactDocument(looksSvg ? "svg" : "html", html, input.color_scheme ?? "dark") : html;
    label = input.artifact ? "the artifact" : "the HTML";
  }

  const phone = input.device === "phone";
  const width = clamp(input.width ?? (phone ? 390 : 1280), 240, 2560);
  const height = clamp(input.height ?? (phone ? 844 : 800), 240, 4000);
  const scheme = input.color_scheme ?? "dark";

  return withBrowser(async (browser) => {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: phone ? 2 : 1,
      isMobile: phone,
      hasTouch: phone,
      colorScheme: scheme,
      ignoreHTTPSErrors: true,
    });
    const errors: string[] = [];
    const warnings: string[] = [];
    const failed: string[] = [];
    const add = (list: string[], s: string) => {
      if (list.length < MAX_LIST && !list.includes(s)) list.push(s);
    };
    try {
      const page = await context.newPage();
      page.on("console", (m: ConsoleMessage) => {
        const where = m.location()?.url ? ` (${short(m.location().url)}${m.location().lineNumber >= 0 ? `:${m.location().lineNumber + 1}` : ""})` : "";
        // A failed load is listed under failed requests, with its method and status.
        if (m.type() === "error" && /^Failed to load resource/.test(m.text())) return;
        if (m.type() === "error") add(errors, `console.error: ${m.text().slice(0, 600)}${where}`);
        else if (m.type() === "warning") add(warnings, `${m.text().slice(0, 400)}${where}`);
      });
      page.on("pageerror", (err: Error) => add(errors, `Uncaught ${err.name ?? "Error"}: ${String(err.message).slice(0, 600)}`));
      const quiet = (u: string) => /\/favicon\.ico(\?|$)/.test(u);
      page.on("requestfailed", (r: Request) => !quiet(r.url()) && add(failed, `${r.method()} ${short(r.url())}: ${r.failure()?.errorText ?? "failed"}`));
      page.on("response", (r: Response) => {
        if (r.status() >= 400 && !quiet(r.url())) add(failed, `${r.request().method()} ${short(r.url())}: ${r.status()} ${r.statusText()}`.trim());
      });

      // The artifact theme's fonts point at Clod's own assets: read them from disk, so the
      // check doesn't depend on Clod's port answering (or its password).
      if (setContent !== null && input.artifact) {
        const assets = path.join(config.webDir, "assets");
        await page.route(`http://127.0.0.1:${config.port}/assets/**`, async (route) => {
          const name = path.basename(new URL(route.request().url()).pathname);
          const file = path.join(assets, name);
          if (!/\.(woff2?|ttf|otf)$/i.test(name) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
          const type = name.endsWith(".woff2") ? "font/woff2" : name.endsWith(".woff") ? "font/woff" : name.endsWith(".otf") ? "font/otf" : "font/ttf";
          return route.fulfill({ status: 200, contentType: type, headers: { "Access-Control-Allow-Origin": "*" }, body: await fs.promises.readFile(file) });
        });
      }
      const started = Date.now();
      let status: number | null = null;
      try {
        if (setContent !== null) await page.setContent(setContent, { waitUntil: "load", timeout: NAV_TIMEOUT });
        else status = (await page.goto(goto!, { waitUntil: "load", timeout: NAV_TIMEOUT }))?.status() ?? null;
      } catch (err) {
        const msg = String((err as Error).message ?? err).split("\n")[0];
        if (/ERR_CONNECTION_REFUSED/.test(msg)) return { text: `Nothing is answering at ${label}. Is the dev server running?`, isError: true };
        add(errors, `Loading stopped: ${msg}`);
      }
      // Let scripts settle: network quiet, then any extra wait asked for.
      await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      if (input.wait_ms) await page.waitForTimeout(clamp(input.wait_ms, 0, 15_000));
      const loadMs = Date.now() - started;

      const shot = await screenshot(page, input, height);
      const title = await page.title().catch(() => "");
      const finalUrl = setContent !== null ? null : short(page.url());

      const lines = [
        `Rendered ${label}${finalUrl && input.url && !label.endsWith(finalUrl) ? ` (ended up at ${finalUrl})` : ""}${status ? `, HTTP ${status}` : ""}, in ${(loadMs / 1000).toFixed(1)}s.`,
        `${width}×${height}${phone ? " phone" : ""}, ${scheme} colour scheme${title ? `, title "${title}"` : ""}.${shot.note ? ` ${shot.note}` : ""}`,
      ];
      if (!errors.length && !failed.length) lines.push("No errors.");
      if (errors.length) lines.push(`Errors (${errors.length}):`, ...errors.map((e) => `- ${e}`));
      if (failed.length) lines.push(`Failed requests (${failed.length}):`, ...failed.map((e) => `- ${e}`));
      if (warnings.length) lines.push(`Warnings (${warnings.length}):`, ...warnings.map((e) => `- ${e}`));
      lines.push("The screenshot is attached. The person sees it in the conversation too.");
      return { text: lines.join("\n"), image: shot.image };
    } finally {
      await context.close().catch(() => {});
    }
  });
}

async function screenshot(page: Page, input: CheckInput, viewportHeight: number): Promise<{ image?: CheckResult["image"]; note?: string }> {
  try {
    if (input.selector) {
      const el = page.locator(input.selector).first();
      if ((await el.count()) === 0) return { note: `Nothing matches ${input.selector}, so there's no screenshot.` };
      const buf = await el.screenshot({ type: "jpeg", quality: 80, timeout: 5000 });
      return { image: { data: buf.toString("base64"), mimeType: "image/jpeg" }, note: `Screenshot of ${input.selector}.` };
    }
    let note: string | undefined;
    let clip: { x: number; y: number; width: number; height: number } | undefined;
    if (input.full_page) {
      const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
      if (size.h > MAX_FULL_HEIGHT) {
        clip = { x: 0, y: 0, width: size.w, height: MAX_FULL_HEIGHT };
        note = `The page is ${size.h}px tall; the screenshot stops at ${MAX_FULL_HEIGHT}px.`;
      } else if (size.h > viewportHeight) note = `Full page, ${size.h}px tall.`;
    }
    const buf = await page.screenshot({ type: "jpeg", quality: 80, fullPage: Boolean(input.full_page) && !clip, clip, timeout: 10_000 });
    return { image: { data: buf.toString("base64"), mimeType: "image/jpeg" }, note };
  } catch (err) {
    return { note: `The screenshot failed: ${String((err as Error).message).split("\n")[0]}` };
  }
}

async function insideFolder(cwd: string, file: string): Promise<{ ok: true; full: string; rel: string } | { ok: false; error: string }> {
  try {
    const root = await fs.promises.realpath(cwd);
    const full = await fs.promises.realpath(path.resolve(root, file));
    const rel = path.relative(root, full);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return { ok: false, error: "That file is outside this session's folder." };
    const stat = await fs.promises.stat(full);
    if (!stat.isFile()) return { ok: false, error: "That's a folder. Give an HTML file." };
    return { ok: true, full, rel: rel.split(path.sep).join("/") };
  } catch {
    return { ok: false, error: `${file} isn't there.` };
  }
}

const clamp = (n: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo)));

function short(u: string): string {
  try {
    const x = new URL(u);
    if (x.protocol === "data:") return "a data: URL";
    if (x.protocol === "file:") return path.basename(decodeURIComponent(x.pathname));
    return `${x.host}${x.pathname}${x.search}`.slice(0, 200);
  } catch {
    return u.slice(0, 200);
  }
}
