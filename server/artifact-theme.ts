import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// Resonant's artifact theme on the server, so a preview check of an artifact looks like the
// artifact will in the page. The page builds the same thing from its live CSS
// (Artifacts.tsx themeCss); test/preview.test.ts checks these values still match
// web/src/styles.css and workbench.css.

export const THEME_TOKENS = {
  dark: {
    "--bg": "#0c0b09",
    "--bg-2": "#131210",
    "--bg-3": "#1a1815",
    "--surface": "#211f1b",
    "--text": "#e2dbd0",
    "--text-2": "#a59b8e",
    "--text-3": "#968e82",
    "--line": "rgba(255, 255, 255, 0.06)",
    "--line-2": "rgba(255, 255, 255, 0.12)",
    "--amber": "#c9a87c",
    "--amber-bright": "#e3c49a",
    "--lavender": "#a893c0",
    "--add": "#8fc79e",
    "--del": "#df8a86",
    "--chart-1": "#c9a87c",
    "--chart-2": "#a893c0",
    "--chart-3": "#8fc79e",
    "--chart-4": "#df8a86",
    "--chart-5": "#7fb0c9",
    "--chart-6": "#e4936a",
  },
  light: {
    "--bg": "#f6f1e9",
    "--bg-2": "#efe8dd",
    "--bg-3": "#e8dfd1",
    "--surface": "#fffcf6",
    "--text": "#2b241c",
    "--text-2": "#5e5245",
    "--text-3": "#675b4e",
    "--line": "rgba(60, 40, 20, 0.1)",
    "--line-2": "rgba(60, 40, 20, 0.18)",
    "--amber": "#8a6a3c",
    "--amber-bright": "#74572d",
    "--lavender": "#6b5a86",
    "--add": "#2a6b42",
    "--del": "#9a3c32",
    "--chart-1": "#8a6a3c",
    "--chart-2": "#6b5a86",
    "--chart-3": "#2a6b42",
    "--chart-4": "#9a3c32",
    "--chart-5": "#2f6680",
    "--chart-6": "#9d4a25",
  },
} as const;

const FONTS = {
  "--font-serif": '"Lora", Georgia, "Times New Roman", serif',
  "--font-sans": '"Inter Variable", "Inter", -apple-system, "Segoe UI", system-ui, sans-serif',
  "--font-mono": '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "Cascadia Code", Consolas, monospace',
};

let fontFaces: string | null = null;

/**
 * Resonant's own @font-face rules from the built page's CSS, pointing at this server, so a
 * checked artifact gets Lora, Inter and JetBrains Mono like it does in the page.
 */
export function clodFontFaces(origin = `http://127.0.0.1:${config.port}`): string {
  if (fontFaces !== null) return fontFaces;
  const assets = path.join(config.webDir, "assets");
  const out: string[] = [];
  try {
    for (const name of fs.readdirSync(assets)) {
      if (!name.endsWith(".css")) continue;
      const css = fs.readFileSync(path.join(assets, name), "utf8");
      for (const m of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
        const rule = m[0];
        if (!/font-family:\s*["']?(Lora|Inter Variable|JetBrains Mono Variable)/i.test(rule)) continue;
        out.push(
          rule.replace(/url\((['"]?)([^)'"]+)\1\)/g, (_all, _q, u: string) => {
            if (/^(data:|https?:)/i.test(u)) return `url(${u})`;
            const abs = u.startsWith("/") ? u : `/assets/${u.replace(/^\.\//, "")}`;
            return `url(${origin}${abs})`;
          }),
        );
      }
    }
  } catch {
    // not built yet: system fonts stand in
  }
  fontFaces = out.join("\n");
  return fontFaces;
}

export function artifactThemeCss(mode: "dark" | "light"): string {
  const vars = { ...THEME_TOKENS[mode], ...FONTS, "--radius": "10px" };
  const body = Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(";");
  return `:root{${body};color-scheme:${mode}}`;
}

/** An artifact as the page frames it: Resonant's theme and fonts, on the conversation's background. */
export function artifactDocument(type: "html" | "svg", content: string, mode: "dark" | "light"): string {
  const head =
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<style>${clodFontFaces()}</style><style>${artifactThemeCss(mode)}</style>` +
    // The page shows artifacts on the conversation's background; a screenshot needs it too.
    `<style>html{background:var(--bg)}html,body{margin:0;color:var(--text);font:15px/1.6 var(--font-sans)}*{box-sizing:border-box}svg{max-width:100%;height:auto}</style>`;
  if (type === "svg") return `<!doctype html><html data-theme="${mode}"><head>${head}</head><body>${content}</body></html>`;
  if (/<head[^>]*>/i.test(content)) return content.replace(/<head[^>]*>/i, (m) => m + head);
  if (/<html[^>]*>/i.test(content)) return content.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return `<!doctype html><html data-theme="${mode}"><head>${head}</head><body>${content}</body></html>`;
}
