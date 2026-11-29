import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// claude.ai artifacts: Settings › General turns Claude Code's own Artifact tool on for new
// sessions. A page Claude publishes (or reads) shows as a card that opens Resonant's copy beside the
// chat, with a link to the live page on claude.ai. claude.ai can't be framed, so it's a copy.

test.describe.configure({ mode: "serial" });

test("with the setting on, a published claude.ai page opens beside the chat and links to claude.ai", async ({ page }) => {
  await signIn(page);
  try {
    // Off by default (a session without it is covered in test/claude-artifacts.test.ts). This file
    // runs last: its new session would push "Plan the tomato beds" out of the folder's first five.
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "General" }).first().click();
    const toggle = page.getByRole("switch", { name: "Let sessions use claude.ai artifacts" });
    await expect(toggle).not.toBeChecked();
    await toggle.click({ force: true });
    await expect(page.getByText("Saved.")).toBeVisible();
    await expect(toggle).toBeChecked();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "New session" }).first().click();
    // In garden-app, where the page is (earlier specs can leave another folder as the latest).
    await page.locator(".folder-pick-btn").click();
    await page.getByRole("dialog", { name: "Choose a folder" }).getByRole("option", { name: /^garden-app/ }).click();
    await page.getByPlaceholder("Describe what you want Claude to do").fill("claude-artifact publish planting-calendar.html");
    await page.getByPlaceholder("Describe what you want Claude to do").press("Enter");
    await expect(page.getByText("Published it on claude.ai.")).toBeVisible();

    const card = page.locator(".cl-card");
    await expect(card).toContainText("Planting calendar");
    await expect(card).toContainText("Published to claude.ai");
    await expect(card.getByRole("link", { name: "Open Planting calendar on claude.ai" })).toHaveAttribute("href", /^https:\/\/claude\.ai\/artifact\/Fk[0-9a-f]{20}$/);

    // Opens Resonant's copy in the side panel, in the sandboxed frame, with the claude.ai link.
    await card.getByRole("button", { name: /Planting calendar: open beside the chat/ }).click();
    const panel = page.locator(".ap");
    await expect(panel.locator(".ttl")).toHaveText("Planting calendar");
    await expect(panel.getByRole("link", { name: "Open the live page on claude.ai" })).toHaveAttribute("href", /^https:\/\/claude\.ai\/artifact\//);
    await expect(panel.locator(".ap-foot")).toContainText("A copy of the page on claude.ai");
    await expect(page.frameLocator(".ap iframe.art-iframe").getByRole("heading", { name: "Planting calendar" })).toBeVisible();

    // A page read from claude.ai shows the same way, from the file the read saved.
    await composer(page).fill("claude-artifact read https://claude.ai/artifact/GardenPlan42");
    await composer(page).press("Enter");
    await expect(page.getByText("Opened it.")).toBeVisible();
    const read = page.locator(".cl-card", { hasText: "Garden plan" });
    await expect(read).toContainText("Opened from claude.ai");

    // The Library lists both, marked as claude.ai.
    await page.getByRole("toolbar", { name: "Side panel tabs" }).getByRole("button", { name: "Library", exact: true }).click();
    await expect(page.locator(".lib-row", { hasText: "Planting calendar" })).toContainText("claude.ai ·");
  } finally {
    await page.request.patch("/api/settings", { data: { claudeArtifacts: false } }).catch(() => {});
  }
});
