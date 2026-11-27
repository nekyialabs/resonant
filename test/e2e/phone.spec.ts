import { test, expect } from "@playwright/test";
import { composer, PASSWORD } from "./helpers";

// On a phone, the session list is a drawer behind the Sessions button, and a session fills
// the screen.

test("on a phone, the drawer opens a session, which sends, and the drawer comes back", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  // Earlier tests (and their retries) add sessions, which can fold this one under "Show more".
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  while (await more.count()) await more.first().click();
  await list.getByText("Plan the tomato beds").scrollIntoViewIfNeeded();
  await expect(list.getByText("Plan the tomato beds")).toBeInViewport();
  await list.getByText("Plan the tomato beds").click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
  await composer(page).fill("Hello from a phone");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(page.getByText("You said: Hello from a phone")).toBeVisible();
  // Nothing on the page is wider than the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Sessions", exact: true }).first().click();
  await expect(list.getByText("Plan the tomato beds")).toBeInViewport();
});

test("on a phone, a picture Claude sends opens full screen, and a swipe down closes it", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Sessions" }).first().click();
  // In the folder that has photo.jpg, whichever folder earlier tests left as the latest.
  await page.getByRole("button", { name: "New session in garden-app" }).click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Please send me the file photo.jpg");
  await page.getByRole("button", { name: /^(send|start)/i }).first().click();
  const thumb = page.locator(".sent-img img");
  await expect(thumb).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await thumb.click();
  const viewer = page.getByRole("dialog", { name: "photo.jpg" });
  const img = viewer.locator("img.fv-img");
  await expect(img).toBeVisible();
  // A long press must reach the picture itself, so the phone offers Save to Photos.
  expect(await img.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-touch-callout") || "default")).not.toBe("none");
  await expect(viewer.getByRole("status")).toHaveText("Press and hold the picture to save it");
  // Swipe down on the picture: it follows the finger, then closes.
  const box2 = (await img.boundingBox())!;
  const x = box2.x + box2.width / 2;
  const y = box2.y + box2.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x, y + i * 25);
  await page.mouse.up();
  await expect(viewer).toHaveCount(0);
});

test("on a phone, Claude's question card fits the screen and takes a tap", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  while (await more.count()) await more.first().click();
  await list.getByText("Plan the tomato beds").scrollIntoViewIfNeeded();
  await list.getByText("Plan the tomato beds").click();
  await composer(page).fill("A question from a phone");
  await page.getByRole("button", { name: /^send/i }).first().click();
  const card = page.getByRole("form", { name: "Claude asks" });
  await card.getByRole("radio", { name: /North bed/ }).tap();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await card.getByRole("button", { name: "Send answer" }).tap();
  await expect(page.getByText("You answered: North bed", { exact: true })).toBeVisible();
});

test("on a phone, the session header keeps room for the title and the chips live in the details sheet", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  while (await more.count()) await more.first().click();
  await list.getByText("Plan the tomato beds").scrollIntoViewIfNeeded();
  await list.getByText("Plan the tomato beds").click();
  await composer(page).fill("Header check");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(page.getByText("You said: Header check")).toBeVisible();
  const bar = page.locator(".topbar");
  // Whose move it is sits under the title, and the cost chip stays out of the bar.
  await expect(bar.locator(".heading-path .heading-status")).toBeVisible();
  await expect(bar.locator(".top-status")).toBeHidden();
  await expect(bar.locator(".usage-chip:not(.ctx-chip)")).toBeHidden();
  const title = await bar.locator(".heading").boundingBox();
  expect(title!.width).toBeGreaterThan(180);
  // The cost is a row in the details sheet instead.
  await page.getByRole("button", { name: /^Session details/ }).click();
  const sheet = page.getByRole("dialog", { name: "Session details" });
  await sheet.getByRole("button", { name: /Cost so far/ }).click();
  await expect(sheet.getByText("API-equivalent estimate")).toBeVisible();
});
