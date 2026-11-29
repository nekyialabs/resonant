import { test, expect, type Page } from "@playwright/test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { composer, signIn } from "./helpers";

// Pointing at a page in Preview: pick an element, add the page's errors, mark up a picture of
// it, and all three go to Claude with the next message. A small dev server of its own here.

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Seed shop</title>
<style>body{font:16px system-ui;margin:24px;background:#fff;color:#222}.card{padding:16px;border:1px solid #ccc;border-radius:8px;max-width:320px}.save{padding:8px 14px;border-radius:6px;border:0;background:#2d6a4f;color:#fff}</style></head>
<body><h1>Seed shop</h1><div class="card"><p>Tomatoes, 3 packets</p><button class="save" onclick="document.title='clicked'">Save order</button></div>
<script>console.error("price feed failed")</script></body></html>`;

let dev: http.Server;
let port = 0;
test.beforeAll(async () => {
  dev = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(PAGE);
  });
  await new Promise<void>((r) => dev.listen(0, "127.0.0.1", r));
  port = (dev.address() as AddressInfo).port;
});
test.afterAll(() => dev?.close());

async function openPreview(page: Page) {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill(`please run the dev server on ${port}`);
  await box.press("Enter");
  await expect(page.getByText("It's running.")).toBeVisible();
  // The panel stays open from the test before.
  const tab = page.getByRole("button", { name: "Preview", exact: true });
  if (!(await tab.isVisible())) await page.getByRole("button", { name: "Open side panel" }).click();
  await tab.click();
  const frame = page.frameLocator("iframe.preview-frame");
  await expect(frame.getByRole("heading", { name: "Seed shop" })).toBeVisible();
  return frame;
}

test("pick an element, add the errors and a mark-up; Claude gets all three", async ({ page }) => {
  const frame = await openPreview(page);

  // Pick: the page outlines what's under the pointer, and the click doesn't reach the page.
  await page.getByRole("button", { name: "Pick an element" }).click();
  await expect(page.getByText("Click something on the page to tell Claude about it.")).toBeVisible();
  await frame.getByRole("button", { name: "Save order" }).click();
  const chips = page.getByRole("list", { name: "Attached files" });
  const element = chips.locator(".attachment.context").filter({ hasText: "button.save" });
  await expect(element).toBeVisible({ timeout: 20_000 });
  await expect(element.locator("img")).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await expect(page.getByRole("button", { name: "Pick an element" })).toHaveAttribute("aria-pressed", "false");
  expect(await frame.locator("title").textContent()).toBe("Seed shop");

  // The page's errors.
  await page.getByRole("button", { name: /^1 error/ }).click();
  await page.getByRole("button", { name: "Add to message" }).click();
  await expect(chips.locator(".attachment.context.error")).toContainText("1 page error");

  // Mark up: draw a box on a picture of the page, then add it.
  await page.getByRole("button", { name: "Mark up the page" }).click();
  const markup = page.getByRole("dialog", { name: "Mark up the page" });
  await expect(markup.locator("img")).toBeVisible({ timeout: 20_000 });
  const ink = markup.locator("svg.markup-ink");
  const b = (await ink.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.4, { steps: 5 });
  await page.mouse.up();
  await expect(ink.locator("rect")).toHaveCount(2);
  await markup.getByRole("button", { name: "Add to message" }).click();
  await expect(markup).toHaveCount(0);
  await expect(chips.locator(".attachment.context").filter({ hasText: "Marked-up page" })).toBeVisible();

  await composer(page).fill("what did i attach?");
  await composer(page).press("Enter");
  const reply = page.locator(".a-msg").filter({ hasText: "pictures." }).last();
  await expect(reply).toContainText("2 pictures.");
  await expect(reply).toContainText(`Document: Element button.save on localhost:${port}/`);
  await expect(reply).toContainText("selector: button.save");
  await expect(reply).toContainText(`Document: 1 error in the preview of localhost:${port}/`);
  await expect(reply).toContainText("price feed failed");
  await expect(reply).toContainText(`Document: Mark-up of localhost:${port}/`);
  await expect(chips).toHaveCount(0);
});

test("Esc stops picking, and nothing is added", async ({ page }) => {
  const frame = await openPreview(page);
  const pick = page.getByRole("button", { name: "Pick an element" });
  await pick.click();
  await expect(pick).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(pick).toHaveAttribute("aria-pressed", "false");
  // The page works as normal again.
  await frame.getByRole("button", { name: "Save order" }).click();
  await expect.poll(() => frame.locator("title").textContent()).toBe("clicked");
  await expect(page.getByRole("list", { name: "Attached files" })).toHaveCount(0);
});
