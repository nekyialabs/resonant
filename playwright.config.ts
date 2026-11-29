import { defineConfig, devices } from "@playwright/test";

// Page tests: the built Resonant, run against a made-up world with a stand-in Claude Code
// (test/e2e/serve.mjs). `npm run build` first, then `npm run test:e2e`.
// RESONANT_BROWSER points at a Chromium to use instead of Playwright's own download.
const executablePath = process.env.RESONANT_BROWSER || process.env.CLOD_BROWSER || undefined;
const port = Number(process.env.E2E_PORT || 3299);
// The Preview tab's own port. Not Resonant's usual 3198, which a Resonant already running on this
// computer (or one left over from taking screenshots) may hold: then the preview tests fail.
const previewPort = Number(process.env.E2E_PREVIEW_PORT || port + 1);

export default defineConfig({
  testDir: "test/e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "off",
    screenshot: "only-on-failure",
    launchOptions: { executablePath },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, launchOptions: { executablePath } }, testIgnore: /phone\.spec\.ts/ },
    { name: "phone", use: { ...devices["Pixel 7"], launchOptions: { executablePath } }, testMatch: /(phone|a11y)\.spec\.ts/ },
  ],
  webServer: {
    command: "node test/e2e/serve.mjs",
    url: `http://127.0.0.1:${port}/api/me`,
    env: { PORT: String(port), RESONANT_PREVIEW_PORT: String(previewPort) },
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
