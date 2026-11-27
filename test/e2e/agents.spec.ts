import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// A background subagent, as Claude Code 2.1.332 runs them by default: its row says which agent
// it is and keeps working after Claude's turn ends, the strip above the composer says so, View
// opens it, and when it reports back the conversation says so and Claude answers on its own.

test("a background agent: row, working strip, View, and the report back", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("background agent for 4 seconds to check the soil");
  await box.press("Enter");

  const strip = page.locator(".ag-strip");
  await expect(strip).toContainText("1 agent working");
  await expect(strip).toContainText("Check the soil");
  await expect(page.getByText("It's working on that in the background")).toBeVisible();

  // View unfolds the turn and opens the agent's row: what it was asked, its steps so far.
  await strip.getByRole("button", { name: "View", exact: true }).click();
  const row = page.locator(".ag").filter({ hasText: "Check the soil" });
  await expect(row.locator(".ag-chip.kind")).toHaveText("Explore");
  await expect(row.locator(".ag-chip.model")).toHaveText("haiku");
  await expect(row.getByText("Please check the soil.")).toBeVisible();
  await expect(row.getByRole("button", { name: /Read bed-1\.txt/ })).toBeVisible();

  // It reports back: the strip goes, a line says so, the report shows once, Claude answers.
  await expect(strip).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(".ag-back")).toContainText(/Check the soil\s*reported back/);
  await expect(page.getByText("The agent reported back: the soil is fine")).toBeVisible();
  await expect(row.locator(".ag-report")).toContainText("The soil is fine.");
  await expect(row.getByText("The soil is fine.")).toHaveCount(1);
});

test("Stop on the strip stops the agent and Claude carries on", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("background agent for 60 seconds to water the beds");
  await box.press("Enter");
  const strip = page.locator(".ag-strip");
  await expect(strip).toContainText("1 agent working");
  await strip.getByRole("button", { name: "Stop" }).click();
  await expect(strip).toHaveCount(0);
  await expect(page.locator(".ag-back")).toContainText(/Water the beds\s*was stopped/);
  await expect(page.getByText("The agent was stopped before it finished.")).toBeVisible();
});
