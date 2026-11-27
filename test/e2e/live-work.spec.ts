import { test, expect, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Seeing Claude work as it happens: a thought and tool calls grow as they arrive, a running
// command has a clock and can move to the background, background shells show above the
// message box with their output and Stop, and "Tool calls in chat" quietens the conversation.

async function start(page: Page, prompt: string, signedIn = false) {
  if (!signedIn) await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill(prompt);
  await box.press("Enter");
}

test("thinking, a Write and an Edit grow live; a running command has a clock", async ({ page }) => {
  await start(page, "live work");
  const thought = page.locator('.live-block[data-live="thinking"]');
  await expect(thought).toContainText("Thinking");
  await expect(thought.locator(".w-thought")).toContainText("global timer");

  const tool = page.locator('.live-block[data-live="tool"]');
  await expect(tool).toContainText("Writing");
  await expect(tool).toContainText("src/water.ts");
  await expect(tool.locator(".live-text")).toContainText("export function driestBed");
  // Then the Edit, as a diff while its new text arrives.
  await expect(tool).toContainText("Editing");
  await expect(tool.locator(".live-diff")).toContainText("driestBed(beds, log)");

  // The test run: a clock on its row while it runs.
  const run = page.locator(".w-item").filter({ hasText: "npm test -- water" });
  await expect(run.locator(".w-time.live")).toHaveText(/^\d+ s$/);
  await expect(page.getByText("Both new tests pass.")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".live-block")).toHaveCount(0);
});

test("background shells: one strip with output and Stop", async ({ page }) => {
  await start(page, "background demo");
  const strip = page.locator(".bg-strip");
  await expect(strip).toContainText("2 running in the background");
  await strip.getByRole("button", { name: "Show" }).click();
  const server = strip.locator(".bg-row").filter({ hasText: "npm run dev" });
  await server.getByRole("button", { name: "Output" }).click();
  await expect(strip.locator(".bg-output")).toContainText("VITE v6.2.0");
  // Colours and cursor moves are taken out.
  await expect(strip.locator(".bg-output")).not.toContainText("[32m");
  // The row that started it says it's still going.
  await page.locator(".worked").first().click();
  await expect(page.locator(".w-item").filter({ hasText: "npm run dev" }).locator(".w-out.bg")).toContainText("in the background");

  await server.getByRole("button", { name: "Stop npm run dev" }).click();
  await expect(strip).toContainText("Watching");
  await expect(strip).toContainText("tail -f data/sensors.jsonl");
  await expect(page.locator(".w-item").filter({ hasText: "npm run dev" })).toContainText("ran in the background");
});

test("a long command can move to the background", async ({ page }) => {
  await start(page, "long command");
  const row = page.locator(".w-item").filter({ hasText: "npm run test:e2e" });
  await row.getByRole("button", { name: "Run in background" }).click({ timeout: 15_000 });
  await expect(page.getByText("The tests carry on in the background")).toBeVisible();
  const strip = page.locator(".bg-strip");
  await expect(strip).toContainText("Running");
  await expect(strip).toContainText("npm run test:e2e");
});

test("Tool calls in chat: Final reply only and Hide successful", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => localStorage.setItem("clod-tool-calls", "final"));
  await start(page, "live work", true);
  await expect(page.getByText("Both new tests pass.")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".worked")).toHaveCount(0);

  // Settings › Appearance changes it for this device, and the conversation follows.
  await page.evaluate(() => localStorage.setItem("clod-tool-calls", "failed"));
  await page.reload();
  const worked = page.locator(".worked").first();
  await worked.click();
  await expect(page.locator(".w-hidden")).toContainText("3 successful steps hidden");
  await page.evaluate(() => localStorage.removeItem("clod-tool-calls"));
});
