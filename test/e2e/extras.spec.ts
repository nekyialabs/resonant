import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Small touches learned from OpenCode Rune: a side question (/btw) that stays out of the
// conversation, the last turn's time and speed in the details card, and a session opening where
// you left it.

test.describe.configure({ mode: "serial" });

test("/btw asks a side question above the box, and the conversation doesn't change", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Plan the herb bed");
  await box.press("Enter");
  await expect(page.getByText("You said: Plan the herb bed")).toBeVisible();
  const messages = await page.locator(".u-msg, .a-msg").count();

  // It's in the "/" menu, with what it's for.
  await composer(page).fill("/bt");
  await expect(page.getByRole("option", { name: /btw.*side question/ })).toBeVisible();
  await composer(page).fill("/btw which herb did I name first?");
  await composer(page).press("Enter");

  const card = page.getByRole("region", { name: "Side question" });
  await expect(card).toContainText("By the way");
  await expect(card).toContainText("Not part of the conversation");
  await expect(card).toContainText("which herb did I name first?");
  await expect(card.locator(".aside-answer")).toContainText("By the way: which herb did I name first? (after 1 turn)");
  await expect(composer(page)).toHaveValue("");
  await expect(page.locator(".u-msg, .a-msg")).toHaveCount(messages);

  // Picked from the menu it waits for the question; sent with nothing after it, it says what to type.
  await composer(page).fill("/btw");
  await composer(page).press("Enter");
  await expect(composer(page)).toHaveValue("/btw ");
  await composer(page).press("Enter");
  await expect(page.getByText("Type a question after /btw.")).toBeVisible();
  await expect(composer(page)).toHaveValue("/btw ");

  await card.getByRole("button", { name: "Close the side question" }).click();
  await expect(card).toHaveCount(0);
});

test("the details card says how long the last turn took", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Water the slow seedlings");
  await box.press("Enter");
  await expect(page.getByText("You said: Water the slow seedlings")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Session details" }).click();
  const row = page.getByRole("dialog", { name: "Session details" }).locator(".d-row", { hasText: "Last turn" });
  await expect(row).toContainText(/\d(\.\d)?s · \d+ tokens a second/);
});

test("a session opens where you left it, until something new comes in", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const long = (n: number) => `Row ${n}\n` + Array.from({ length: 24 }, (_, i) => `line ${i + 1} of row ${n}`).join("\n");
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill(long(1));
  await box.press("Enter");
  await expect(page.locator(".a-msg").filter({ hasText: "line 24 of row 1" })).toBeVisible();
  for (const n of [2, 3]) {
    await composer(page).fill(long(n));
    await composer(page).press("Enter");
    await expect(page.locator(".a-msg").filter({ hasText: `line 24 of row ${n}` })).toBeVisible();
  }
  // Let the last turn finish first: while it runs, the chat follows the reply down.
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  const scroll = page.locator(".convo .scroll");
  // Read back up to the first reply, and stop there.
  await page.locator(".a-msg").filter({ hasText: "line 24 of row 1" }).first().scrollIntoViewIfNeeded();
  await scroll.evaluate((el) => (el.scrollTop = 0));
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(900);
  const before = await scroll.evaluate((el) => el.scrollTop);
  expect(before).toBeLessThan(200);

  await page.reload();
  await expect(page.locator(".a-msg").filter({ hasText: "line 24 of row 3" })).toBeAttached();
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeLessThan(300);
  const far = await scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(far).toBeGreaterThan(400);

  // A new message since: it opens at the bottom again.
  await composer(page).fill("one more");
  await composer(page).press("Enter");
  await expect(page.getByText("You said: one more")).toBeVisible();
  await page.reload();
  await expect(page.getByText("You said: one more")).toBeVisible();
  await expect.poll(() => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(80);
});
