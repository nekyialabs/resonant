import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// The agent's name, set per machine in Settings › General, shows across the page and goes
// back to "Claude" when cleared. Claude Code keeps its own name.

test("naming the agent in Settings renames it on Home and in the message box", async ({ page }) => {
  await signIn(page);
  try {
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "General" }).first().click();
    const field = page.getByRole("textbox", { name: "Agent's name" });
    await expect(field).toHaveAttribute("placeholder", "Claude");
    await field.fill("Sage");
    await field.press("Enter");
    await expect(page.getByText("Saved.")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.locator(".home-nav", { hasText: "Home" }).click();
    await expect(page.getByText("Sage is here.")).toBeVisible();
    await expect(page.getByLabel("Note for Sage")).toBeVisible();

    await page.getByRole("button", { name: "New session" }).first().click();
    await expect(page.getByPlaceholder("Describe what you want Sage to do")).toBeVisible();

    // Clearing the field goes back to Claude.
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "General" }).first().click();
    await page.getByRole("textbox", { name: "Agent's name" }).fill("");
    await page.getByRole("textbox", { name: "Agent's name" }).press("Enter");
    await expect(page.getByText("Saved.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByPlaceholder("Describe what you want Claude to do")).toBeVisible();
  } finally {
    await page.request.patch("/api/settings", { data: { agentName: null } });
  }
});

test("the name field is never open and empty while a name is set", async ({ page }) => {
  await signIn(page);
  await page.request.patch("/api/settings", { data: { agentName: "Sage" } });
  try {
    // What the field holds the moment it can be typed in: clearing it then must count as a change.
    await page.evaluate(() => {
      const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
      new MutationObserver(() => {
        const field = document.querySelector<HTMLInputElement>(".st-agent-name");
        if (field && !field.disabled) seen.push(field.value);
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled"] });
    });
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "General" }).first().click();
    await expect(page.getByRole("textbox", { name: "Agent's name" })).toHaveValue("Sage");
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain("");
  } finally {
    await page.request.patch("/api/settings", { data: { agentName: null } });
  }
});
