import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signIn } from "./helpers";

// A conversation's background picture: chosen by the person in Session details, or set by the
// agent with its background tool. The machine keeps it, so a reload (or the phone) shows it too.

const here = path.dirname(fileURLToPath(import.meta.url));

test.describe.configure({ mode: "serial" });

async function newSession(page: import("@playwright/test").Page, text: string) {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill(text);
  await box.press("Enter");
  await expect(page.getByText(`You said: ${text}`)).toBeVisible();
}

test("the person chooses a background picture, makes it clearer, and takes it away", async ({ page }) => {
  await newSession(page, "Somewhere calm to talk");
  const details = page.getByRole("dialog", { name: "Session details" });
  await page.getByRole("button", { name: "Session details" }).click();
  await expect(details.getByRole("button", { name: "Choose a background picture" })).toBeVisible();
  await details.locator('.d-bd input[type="file"]').setInputFiles(path.join(here, "fixtures", "photo.jpg"));

  // Behind the conversation, softened by default.
  const layer = page.locator(".convo > .backdrop");
  await expect(layer).toHaveClass(/bd-soft/);
  await expect(layer.locator(".bd-pic")).toHaveAttribute("style", /\/api\/backdrops\/[a-f0-9]{24}/);
  await expect(details.getByRole("button", { name: "Change the background picture" })).toBeVisible();

  await details.getByRole("radio", { name: "Clear" }).click();
  await expect(layer).toHaveClass(/bd-clear/);
  await expect(details.getByRole("radio", { name: "Clear" })).toHaveAttribute("aria-checked", "true");

  // Tap the top left of the small picture: that part stays in view.
  const frame = details.getByRole("button", { name: /Which part of the picture stays in view: the middle/ });
  const box = (await frame.boundingBox())!;
  await page.mouse.click(box.x + 2, box.y + 2);
  await expect(layer.locator(".bd-pic")).toHaveCSS("background-position", /^[0-5]% [0-5]%$/);
  await expect(details.getByRole("button", { name: /stays in view: top left/ })).toBeVisible();

  // Kept by the machine: the page reads it back after a reload.
  await page.waitForTimeout(300);
  await page.reload();
  await expect(layer).toHaveClass(/bd-clear/);
  await expect(layer.locator(".bd-pic")).toHaveCSS("background-position", /^[0-5]% [0-5]%$/);
  // The picture itself loads.
  const src = await layer.locator(".bd-pic").getAttribute("style");
  const file = /\/api\/backdrops\/[a-f0-9]{24}/.exec(src ?? "")![0];
  expect((await page.request.get(file)).status()).toBe(200);

  await page.getByRole("button", { name: "Session details" }).click();
  await details.getByRole("button", { name: "Remove the background picture" }).click();
  await expect(layer).toHaveCount(0);
  await expect(details.getByRole("button", { name: "Choose a background picture" })).toBeVisible();
});

test("the agent sets a background with its tool, and the page shows it at once", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill('resonant-tool resonant background {"picture":"photo.jpg","strength":"faint"}');
  await box.press("Enter");
  const layer = page.locator(".convo > .backdrop");
  await expect(layer).toHaveClass(/bd-faint/);
  await expect(page.getByText("Done.").last()).toBeVisible();
  await page.getByRole("button", { name: /Worked for/ }).click();
  await expect(page.getByRole("button", { name: /Changed the background/ })).toBeVisible();

  // Taken away again, so the other page tests see a plain conversation.
  await page.getByRole("button", { name: "Session details" }).click();
  await page.getByRole("dialog", { name: "Session details" }).getByRole("button", { name: "Remove the background picture" }).click();
  await expect(layer).toHaveCount(0);
});
