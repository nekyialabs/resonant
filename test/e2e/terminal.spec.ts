import { test, expect, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// The side panel's Terminal tab: a real shell in the session's folder, still there (with what
// it printed) after a reload; and Claude's commands keep a tab of their own.

test.describe.configure({ mode: "serial" });

const screen = (page: Page) => page.locator(".term-screen .xterm-rows");

test("the Terminal tab opens a shell in the session's folder that survives a reload", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").click();
  const tabs = page.getByRole("toolbar", { name: "Side panel tabs" });
  await expect(tabs.getByRole("button", { name: "Commands" })).toBeVisible();

  await tabs.getByRole("button", { name: "Terminal" }).click();
  const shells = page.getByRole("toolbar", { name: "Shells" });
  await expect(shells.locator("button.term-chip-main")).toHaveCount(1);
  await expect(page.locator(".term-where")).toHaveText("garden-app");
  await expect(screen(page)).not.toBeEmpty();

  await page.locator(".term-screen").click();
  // Sums to 42 in bash and in PowerShell; the typed line doesn't say 42.
  await page.keyboard.type("echo tomato-$((6*7))");
  await page.keyboard.press("Enter");
  await expect(screen(page)).toContainText("tomato-42");

  // Reload: the same shell, with its scrollback.
  await page.reload();
  await expect(page.getByRole("toolbar", { name: "Shells" }).locator("button.term-chip-main")).toHaveCount(1);
  await expect(screen(page)).toContainText("tomato-42");

  // Another, then close both.
  await page.getByRole("button", { name: "New shell" }).click();
  await expect(shells.locator("button.term-chip-main")).toHaveCount(2);
  // bash here, pwsh on Windows.
  for (let i = 0; i < 2; i++)
    await shells
      .getByRole("button", { name: /^Close / })
      .first()
      .click();
  await expect(page.getByText("No shell open")).toBeVisible();
});

test("Settings › Terminal shows the switches, off for other machines", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Terminal" }).first().click();
  await expect(page.getByRole("switch", { name: /^Terminal on/ })).toBeChecked();
  await expect(page.getByRole("switch", { name: "Open from other machines" })).not.toBeChecked();
});
