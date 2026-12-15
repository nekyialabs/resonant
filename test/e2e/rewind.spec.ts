import { test, expect, type Page } from "@playwright/test";
import { composer, savedSession, signIn } from "./helpers";

// "Edit from here": go back to before one of your messages, with the files or without,
// Undo, send the changed message, and "Fork from here" on a reply. The stand-in Claude Code
// writes a file when told "write <file> <words>", keeping checkpoints as Claude Code does.

test.describe.configure({ mode: "serial" });

async function open(page: Page) {
  await signIn(page);
  // Sessions other tests start can fold this one under "Show N more".
  await (await savedSession(page, "Plan the tomato beds")).click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
}

async function say(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(page.locator(".u-bub", { hasText: text })).toBeVisible();
  await expect(page.locator(".a-msg").last()).toContainText("Wrote beds.md.");
  await expect(page.locator("button.btn.stop")).toHaveCount(0);
}

function editFrom(page: Page, text: string) {
  const msg = page.locator(".u-msg", { has: page.locator(".u-bub", { hasText: text }) });
  return msg.hover().then(() => msg.getByRole("button", { name: "Edit from here" }).click());
}

test("going back with the files, then Undo", async ({ page }) => {
  await open(page);
  await say(page, "write beds.md three beds");
  await say(page, "write beds.md four beds");
  await editFrom(page, "write beds.md four beds");
  const dialog = page.getByRole("dialog", { name: "Edit from here?" });
  await expect(dialog.getByText("1 file Claude changed since")).toBeVisible();
  await expect(dialog.getByText("beds.md", { exact: true })).toBeVisible();
  // Kept as its own session too; Undo puts that copy away again.
  await dialog.getByRole("checkbox", { name: /Keep this conversation/ }).check();
  await dialog.getByRole("button", { name: "Put files back too" }).click();
  await expect(dialog).toHaveCount(0);
  const band = page.getByRole("status").filter({ hasText: "Went back to before" });
  await expect(band).toContainText("and put 1 file back");
  await expect(band.getByRole("button", { name: "Open the old one" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sessions" }).getByText(/before going back/)).toBeVisible();
  await expect(page.locator(".u-bub", { hasText: "write beds.md four beds" })).toHaveCount(0);
  await expect(composer(page)).toHaveValue("write beds.md four beds");
  // No Regenerate while a rewind waits.
  await expect(page.getByRole("button", { name: "Regenerate" })).toHaveCount(0);
  await band.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(/Undone\. The conversation is back, and 1 file is as it was\./)).toBeVisible();
  await expect(page.locator(".u-bub", { hasText: "write beds.md four beds" })).toBeVisible();
  await expect(band).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Sessions" }).getByText(/before going back/)).toHaveCount(0);
});

test("going back and sending a changed message carries on from there", async ({ page }) => {
  await open(page);
  await editFrom(page, "write beds.md four beds");
  const dialog = page.getByRole("dialog", { name: "Edit from here?" });
  await dialog.getByRole("button", { name: "Go back, keep files" }).click();
  const band = page.getByRole("status").filter({ hasText: "Went back to before" });
  await expect(band).toBeVisible();
  await composer(page).fill("write beds.md five beds");
  await composer(page).press("Enter");
  await expect(band).toHaveCount(0);
  await expect(page.locator(".a-msg").last()).toContainText("Wrote beds.md.");
  await expect(page.locator("button.btn.stop")).toHaveCount(0);
  // Read again once the turn ends: the old message is gone for good.
  await expect(page.locator(".u-bub", { hasText: "write beds.md five beds" })).toBeVisible();
  await expect(page.locator(".u-bub", { hasText: "write beds.md four beds" })).toHaveCount(0);
});

test("Fork from here opens a copy of the conversation up to that reply", async ({ page }) => {
  await open(page);
  const reply = page.locator(".a-msg", { hasText: "Three beds, south facing." });
  await reply.hover();
  await reply.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Fork from here" }).click();
  await expect(page.locator(".u-bub", { hasText: "write beds.md five beds" })).toHaveCount(0);
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Sessions" })
      .getByText(/\(fork\)/)
      .first(),
  ).toBeVisible();
  // Put the copy away again, so later tests find one "Plan the tomato beds".
  const copy = await page.evaluate(() => location.hash || location.pathname);
  const id = /[0-9a-f-]{36}/.exec(copy)?.[0];
  expect(id).toBeTruthy();
  const res = await page.request.post(`/api/sessions/${id}/archive`, { data: { archived: true } });
  expect(res.ok()).toBe(true);
});
