import type { Browser } from "playwright-core";

// One headless browser for Claude's preview checks, started on first use and closed after a
// few idle minutes. It uses whichever Chromium this computer has: RESONANT_BROWSER (a path to
// chrome or msedge), then Playwright's own (`npx playwright install chromium`), then an
// installed Chrome, then Edge, which every Windows computer has.

const IDLE_MS = 3 * 60 * 1000;
let browser: Promise<Browser> | null = null;
let users = 0;
let idle: NodeJS.Timeout | null = null;
/** The launch option that worked last time, so later launches go straight to it. */
let found: Record<string, unknown> | null = null;

async function launch(): Promise<Browser> {
  let chromium: typeof import("playwright-core").chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new Error("playwright-core isn't installed on this computer. Run npm install in Resonant's folder, then restart Resonant.");
  }
  // Root (a container or a VPS) can't use Chromium's sandbox.
  const args = typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : [];
  // Checked pages only get out through a proxy (preview-network.ts), which WebRTC would go
  // around. Chrome and Playwright's headless shell each have their own name for the switch.
  args.push("--webrtc-ip-handling-policy=disable_non_proxied_udp", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
  const tries: Record<string, unknown>[] = found
    ? [found]
    : [...(process.env.RESONANT_BROWSER ? [{ executablePath: process.env.RESONANT_BROWSER }] : []), {}, { channel: "chrome" }, { channel: "msedge" }];
  const errors: string[] = [];
  for (const opt of tries) {
    try {
      const b = await chromium.launch({ headless: true, args, ...opt });
      found = opt;
      return b;
    } catch (err) {
      errors.push(String((err as Error).message ?? err).split("\n")[0]);
    }
  }
  found = null;
  throw new Error(
    `Resonant couldn't start a browser for the preview check. Install Chrome or Edge, or run \`npx playwright install chromium\` in Resonant's folder, or set RESONANT_BROWSER to a Chromium executable. (${errors.join("; ")})`,
  );
}

/** Runs `fn` with the shared browser. */
export async function withBrowser<T>(fn: (b: Browser) => Promise<T>): Promise<T> {
  if (idle) clearTimeout(idle);
  idle = null;
  users++;
  try {
    if (!browser) {
      browser = launch();
      browser.catch(() => (browser = null));
    }
    const b = await browser;
    if (!b.isConnected()) {
      browser = null;
      return await withBrowser(fn);
    }
    return await fn(b);
  } finally {
    users--;
    if (users === 0) {
      idle = setTimeout(() => void closeBrowser(), IDLE_MS);
      idle.unref();
    }
  }
}

export async function closeBrowser(): Promise<void> {
  const b = browser;
  browser = null;
  if (idle) clearTimeout(idle);
  idle = null;
  await b?.then((x) => x.close()).catch(() => {});
}
