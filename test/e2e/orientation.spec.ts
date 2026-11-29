import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Resonant's "your space" guide: a session starts with it at the end of Claude Code's system
// prompt (the stand-in Claude Code repeats what it was given), Settings › General shows it and
// turns it off per machine, and the space tool answers from the running session.

test.describe.configure({ mode: "serial" });

test("a new session starts with the guide, and Settings can show it and turn it off", async ({ page }) => {
  await signIn(page);
  try {
    await page.getByRole("button", { name: "New session" }).first().click();
    const box = page.getByPlaceholder("Describe what you want Claude to do");
    await box.fill("what were you told?");
    await box.press("Enter");
    await expect(page.getByText("Resonant told me:")).toBeVisible();
    await expect(page.getByText("Your space in Resonant").first()).toBeVisible();
    await expect(page.getByText(/When you're not sure what's here .*mcp__resonant__space/)).toBeVisible();

    // Settings › General: on, with what the agent reads.
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "General" }).first().click();
    const toggle = page.getByRole("switch", { name: "Tell Claude about Resonant" });
    await expect(toggle).toBeChecked();
    await page.getByRole("button", { name: "See what Claude reads" }).click();
    const preview = page.locator(".st-orientation pre");
    await expect(preview).toContainText("# Your space in Resonant");
    await expect(preview).toContainText("## Reach for this when");

    // Off: still shows what it would say, and new sessions start without it.
    await toggle.click({ force: true });
    await expect(page.getByText("Saved.")).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByText("With it on, Claude would read:")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "New session" }).first().click();
    await page.getByPlaceholder("Describe what you want Claude to do").fill("what were you told?");
    await page.getByPlaceholder("Describe what you want Claude to do").press("Enter");
    await expect(page.getByText("Resonant added nothing to my system prompt.")).toBeVisible();
  } finally {
    await page.request.patch("/api/settings", { data: { tellAgent: true } });
  }
});

test("the space tool tells the agent what's here", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill('resonant-tool resonant space {}');
  await box.press("Enter");
  await expect(page.getByText("Done.").last()).toBeVisible();
  await expect(page.getByText("That didn't work.")).toHaveCount(0);
  // Its row says what it did; open it for the answer.
  await page.getByRole("button", { name: /Worked for/ }).click();
  const row = page.getByRole("button", { name: /Looked around/ });
  await row.click();
  const answer = page.locator(".w-item", { has: row });
  await expect(answer).toContainText("## Where you are");
  await expect(answer).toContainText("## MCP servers");
  await expect(composer(page)).toBeVisible();
});
