import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Never fork a live session. serve.mjs sets up a home session (on Settings' list, so Clod
// shows it and won't open it) and a session the Desktop app runs right now (from a made-up
// process list: nothing real is looked at or closed). Named to run after the other files: once
// it's taken over, the greenhouse folder is the latest, and New session would start there.

test.describe.configure({ mode: "serial" });

test("a home session shows, reads, and won't take a message", async ({ page }) => {
  await signIn(page);
  const sessions = page.getByRole("navigation", { name: "Sessions" });
  await expect(sessions.getByText("home session")).toBeVisible();
  await sessions.getByText("Good morning, Wren").click();
  await expect(page.getByText("Morning. The door is open and the clock is set for two.")).toBeVisible();
  await expect(page.getByText("This is a home session that runs in another app.")).toBeVisible();
  await composer(page).fill("are you there?");
  await expect(page.getByRole("button", { name: /^A home session/ })).toBeDisabled();
});

test("a session open in another app says so, and Cancel closes nothing", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Sketch the greenhouse layout").click();
  await expect(page.getByText("This session is open in another app")).toBeVisible();
  await expect(page.getByText(/claude\.exe, PID 26656/)).toBeVisible();
  // Sending waits until the person picks: take it over, or continue in a copy.
  await composer(page).fill("one more bench?");
  await expect(page.getByRole("button", { name: /^Open in another app/ })).toBeDisabled();
  await page.getByRole("button", { name: "Take over…" }).click();
  await expect(page.getByText(/Close claude\.exe \(PID 26656\) in the other app/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.reload();
  await expect(page.getByText("This session is open in another app")).toBeVisible();
});

test("Check again, with the other app still running, answers and can be pressed again", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Sketch the greenhouse layout").click();
  await expect(page.getByText("This session is open in another app")).toBeVisible();
  await page.getByRole("button", { name: "Check again" }).click();
  // The same app is still there: the banner stays, and the button comes back.
  await expect(page.getByRole("button", { name: "Check again" })).toBeEnabled();
  await expect(page.getByText(/claude\.exe, PID 26656/)).toBeVisible();
});

test("Take over, confirmed, opens it here and it answers", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Sketch the greenhouse layout").click();
  await page.getByRole("button", { name: "Take over…" }).click();
  await page.getByRole("button", { name: "Close it and take over" }).click();
  await expect(page.getByText(/Closed claude\.exe \(PID 26656\) in the other app/)).toBeVisible();
  await expect(page.getByText("This session is open in another app")).toHaveCount(0);
  await composer(page).fill("one more bench?");
  await composer(page).press("Enter");
  await expect(page.getByText("You said: one more bench?")).toBeVisible();
});

test("Settings lists home sessions by name", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "General" }).first().click();
  await expect(page.getByRole("heading", { name: "Home sessions" })).toBeVisible();
  const settings = page.locator(".st-group", { hasText: "Home sessions" });
  await expect(settings.getByText("Good morning, Wren")).toBeVisible();
  // By its title and folder: nobody needs to know a session id.
  await expect(settings.getByText(/^wren-home · /)).toBeVisible();
});

test("a session open in another app becomes a home session from its banner, and the palette lets Clod open it again", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Water the seedlings").click();
  await expect(page.getByText("This session is open in another app")).toBeVisible();
  await page.getByRole("button", { name: "Make it a home session" }).click();
  await expect(page.getByText("This is a home session that runs in another app.")).toBeVisible();
  await expect(page.getByText("This session is open in another app")).toHaveCount(0);

  await page.keyboard.press("Control+k");
  await page.keyboard.type("home session");
  await page.getByRole("dialog").getByText("Let Clod open this session").click();
  await expect(page.getByText("Clod may open it again")).toBeVisible();
  await expect(page.getByText("This is a home session that runs in another app.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
});

test("Settings picks a home session by its title, and takes it off again", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "General" }).first().click();
  const group = page.locator(".st-group", { hasText: "Home sessions" });
  // Far down the list by now (earlier tests made many sessions): the list scrolls, and stays open.
  const pick = group.getByRole("button", { name: "Session to make a home session" });
  // Scrolled to first: a scroll under an open list closes it, as a native one would.
  await pick.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await pick.click();
  await page.getByRole("option", { name: /Water the seedlings/ }).click();
  await expect(pick).toHaveText("Water the seedlings");
  await group.getByRole("button", { name: "Add" }).click();
  await expect(group.locator(".st-home-row", { hasText: "Water the seedlings" })).toBeVisible();
  await group.getByRole("button", { name: "Let Clod open Water the seedlings" }).click();
  await expect(group.getByText("Water the seedlings")).toHaveCount(0);
});
