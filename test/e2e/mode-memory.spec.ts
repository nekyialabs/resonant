import { test, expect, type Page } from "@playwright/test";
import { signIn, savedSession } from "./helpers";

// A chat's permission mode is kept by the machine, not just by the browser that picked it:
// another browser (the phone), a reload, or a cleared one shows the same mode.

test.describe.configure({ mode: "serial" });

const chip = (page: Page) => page.locator(".mode-chip");

// The orchard plan: a saved session nobody has open (the tomato beds start open, picked up
// after the "restart" serve.mjs makes).
async function open(page: Page) {
  await signIn(page);
  await (await savedSession(page, "Make a plan for the orchard")).click();
  await expect(page.getByText("Planned.")).toBeVisible();
}

async function pick(page: Page, label: string) {
  await chip(page).click();
  await page.locator(".mode-row", { hasText: label }).click();
  await expect(chip(page)).toContainText(label);
}

test("a mode picked in one browser shows in another, and survives a reload with nothing saved", async ({ page, browser }) => {
  await open(page);
  await pick(page, "Accept edits");

  // Another browser: nothing of the first one's storage.
  const other = await browser.newContext();
  const phone = await other.newPage();
  await open(phone);
  await expect(chip(phone)).toContainText("Accept edits");

  // This browser forgets everything it saved, then reloads.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByText("Planned.")).toBeVisible();
  await expect(chip(page)).toContainText("Accept edits");

  // A switch in the other browser reaches this one. (Nothing is sent here: the orchard has to
  // stay an old, closed session for the other tests. hub.test.ts sends in a kept mode.)
  await pick(phone, "Plan first");
  await expect(chip(page)).toContainText("Plan first");
  await pick(page, "Ask before acting");
  await expect(chip(phone)).toContainText("Ask before acting");
  await other.close();
});
