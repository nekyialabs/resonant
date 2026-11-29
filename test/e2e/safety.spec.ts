import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Crash and restart safety. serve.mjs leaves two turns "running" from a Resonant before this one:
// one Resonant picks up at start, one whose folder has gone. It also saves a session with a plan
// step the page can't draw, and the stand-in Claude Code hears "overloaded" for a prompt with
// "busy" in it.

test.describe.configure({ mode: "serial" });

const sessions = (page: import("@playwright/test").Page) => page.getByRole("navigation", { name: "Sessions" });

test("a turn the restart cut off is picked up again, with a line that says so", async ({ page }) => {
  await signIn(page);
  await sessions(page).getByText("Plan the tomato beds").click();
  // The line names the agent as it was called at the pick-up (agent-name.spec.ts renames it a while).
  await expect(page.getByText(/^Resonant restarted while \S+ was working, so \S+ picked the turn up again\.$/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Carrying on: the third bed is dug too.")).toBeVisible();
  // What was queued behind it went in after.
  await expect(page.getByText("You said: Then water them")).toBeVisible();
});

test("a turn that couldn't be picked up says why when the session opens", async ({ page }) => {
  await signIn(page);
  await sessions(page).getByText("Label the plum trees").click();
  await expect(page.getByText("Labelling the first row.")).toBeVisible();
  const note = page.locator(".restart-note");
  await expect(note).toContainText("A restart of Resonant stopped this turn before Claude finished.");
  await expect(note).toContainText("Folder not found");
});

test("a message the page can't draw breaks only the conversation, and the composer still works", async ({ page }) => {
  await signIn(page);
  await sessions(page).getByText("Make a plan for the orchard").click();
  // The plan is in the turn's steps: opening them draws it.
  await page.getByRole("button", { name: /Worked · 1 step/ }).click();
  const alert = page.getByRole("alert").filter({ hasText: "The conversation stopped working" });
  await expect(alert).toBeVisible();
  await expect(alert.getByRole("button", { name: "Reload this part" })).toBeVisible();
  // The rest of the page is fine.
  await expect(composer(page)).toBeEditable();
  await expect(sessions(page)).toBeVisible();

  // The error reached the server, and Settings › Diagnostics shows it.
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("button", { name: "Diagnostics" }).first().click();
  await expect(page.getByText("Errors pages reported")).toBeVisible();
  await expect(page.locator(".dg-row").filter({ hasText: "The conversation" }).first()).toBeVisible();
  await expect(page.locator(".dg-log")).toContainText("[page] the conversation");
});

test("Diagnostics shows the restart, what runs, versions and the log, and copies a report", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("button", { name: "Diagnostics" }).first().click();
  await expect(page.getByRole("switch", { name: "Pick up turns a restart cut off" })).toBeChecked();
  const restarts = page.getByRole("list", { name: "Turns the last restart cut off" });
  await expect(restarts.locator(".dg-row").filter({ hasText: "Plan the tomato beds" })).toContainText("Picked up again, with 1 queued message");
  await expect(restarts.locator(".dg-row").filter({ hasText: "Label the plum trees" })).toContainText("Stopped. Folder not found");
  await expect(page.getByText(/Agent SDK \d/)).toBeVisible();
  await expect(page.locator(".dg-log")).toContainText("[restart] Picked up the turn in");
  // The session Resonant picked up runs here now, and Stop closes it after a second press.
  const row = page.getByRole("list", { name: "Sessions with Claude Code running" }).locator(".dg-row").filter({ hasText: "Plan the tomato beds" });
  await row.getByRole("button", { name: /^Stop Claude Code in/ }).click();
  await row.getByRole("button", { name: "Close it" }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Copy report" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain("Resonant diagnostics");
  expect(text).toContain("Turns the last restart cut off:");
});

test("Anthropic being busy shows as a retry line, which goes once Claude answers", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("A busy afternoon");
  await box.press("Enter");
  const line = page.locator(".retry-line");
  await expect(line).toContainText("Anthropic is overloaded, trying again (1 of 10)");
  await expect(line).toContainText("(2 of 10)");
  await expect(page.getByText("You said: A busy afternoon")).toBeVisible();
  await expect(line).toHaveCount(0);
});
