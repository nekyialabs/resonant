import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// The agent's HUD: it comes with the person's message (the stand-in Claude Code repeats what it
// was given), never shows in the conversation, and Settings › General has a switch for each line
// and the latest one to look at.

test("the agent gets a HUD the person doesn't see, and Settings shows the latest and turns a line off", async ({ page }) => {
  await signIn(page);
  const ask = async () => {
    await page.getByRole("button", { name: "New session" }).first().click();
    const box = page.getByPlaceholder("Describe what you want Claude to do");
    await box.fill("what's on your hud?");
    await box.press("Enter");
  };
  try {
    await ask();
    await expect(page.getByText(/My HUD says: .*a new chat.*they're on their computer/)).toBeVisible();
    await expect(page.getByText(/In reach .*react/).first()).toBeVisible();
    // Their own message reads as they wrote it.
    await expect(page.locator(".u-msg").filter({ hasText: "what's on your hud?" }).first()).not.toContainText("resonant-hud");

    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "General" }).first().click();
    await expect(page.getByRole("heading", { name: "Claude's HUD" })).toBeVisible();
    await page.getByRole("button", { name: "See what Claude saw" }).click();
    await expect(page.locator(".st-orientation pre").last()).toContainText("a new chat");
    const reach = page.getByRole("switch", { name: "What's in reach" });
    await expect(reach).toBeChecked();
    await reach.click({ force: true });
    await expect(page.getByText("Saved.")).toBeVisible();
    await expect(reach).not.toBeChecked();
    await page.keyboard.press("Escape");

    await ask();
    await expect(page.getByText(/My HUD says: .*a new chat/)).toBeVisible();
    await expect(page.getByText(/In reach .*react/)).toHaveCount(0);
  } finally {
    await page.request.patch("/api/settings", { data: { hud: { reach: true } } });
  }
});
