import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// The everyday flows, in order, on one server: sign in, open a saved session, send, approve a
// tool, start a new session, and find things with the palette. Claude Code is the stand-in from
// test/fake-claude: it answers "You said: …", and asks to run a command when told "permission".

test.describe.configure({ mode: "serial" });

test("a wrong password is refused", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill("not it");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sessions" })).toHaveCount(0);
});

test("signing in lists saved sessions by folder", async ({ page }) => {
  await signIn(page);
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  await expect(sessions.getByText("garden-app")).toBeVisible();
  await expect(sessions.getByText("Plan the tomato beds")).toBeVisible();
});

test("a saved session opens with its history, and answers a new message", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
  await composer(page).fill("What about basil?");
  await composer(page).press("Enter");
  await expect(page.getByText("You said: What about basil?")).toBeVisible();
});

test("a tool waits for approval, and Allow runs it", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").click();
  await composer(page).fill("Run the check, permission granted?");
  await composer(page).press("Enter");
  const allow = page.getByRole("button", { name: "Allow", exact: true }).first();
  await expect(allow).toBeVisible();
  await expect(page.getByText("echo hello from the fake").first()).toBeVisible();
  await allow.click();
  await expect(page.getByText("Ran it: hello from the fake.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
});

test("Deny tells Claude no", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").click();
  await composer(page).fill("permission to try again?");
  await composer(page).press("Enter");
  await page.getByRole("button", { name: "Deny", exact: true }).first().click();
  await expect(page.getByText("Okay, I didn't run it.")).toBeVisible();
});

test("a new session starts in a folder", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await expect(box).toBeVisible();
  // The folder picker offers folders Claude Code has worked in; the saved session's is one.
  await box.fill("Sketch a watering schedule");
  await box.press("Enter");
  await expect(page.getByText("You said: Sketch a watering schedule")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sessions" }).getByText("Sketch a watering schedule")).toBeVisible();
});

test("the command palette finds a session", async ({ page }) => {
  await signIn(page);
  // The shortcut listens once the app has drawn; a key pressed before that is lost.
  await expect(page.getByRole("navigation", { name: "Sessions" })).toBeVisible();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.type("tomato");
  await expect(dialog.getByText("Plan the tomato beds").first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
});

test("Settings opens and shows Claude Code's versions", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("heading", { name: "Settings" }).first()).toBeVisible();
  await page.getByRole("button", { name: /Claude Code/ }).first().click();
  await expect(page.getByText("Built into Clod")).toBeVisible();
});
