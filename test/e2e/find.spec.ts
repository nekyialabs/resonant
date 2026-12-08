import { test, expect, type Page } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Find in this conversation: Ctrl+F searches everything loaded, folded work included, steps
// through the matches, and unfolds the turn and the row a match sits in.

test.describe.configure({ mode: "serial" });

/** How many matches are marked on the page, and whether one is the current one. */
const marked = (page: Page) =>
  page.evaluate(() => ({
    all: CSS.highlights.get("clod-find")?.size ?? 0,
    current: CSS.highlights.get("clod-find-current")?.size ?? 0,
    text: [...(CSS.highlights.get("clod-find-current") ?? [])].map((r) => r.toString()).join(""),
  }));

test("Ctrl+F finds words in folded work, opens the row, and steps through the matches", async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("live work");
  await box.press("Enter");
  await expect(page.getByText("Both new tests pass.")).toBeVisible({ timeout: 20_000 });
  await composer(page).fill("And the north beds?");
  await composer(page).press("Enter");
  await expect(page.getByText("You said: And the north beds?")).toBeVisible();

  // The turn's work is folded: the test output isn't on the page at all.
  const worked = page.locator(".work-group > .worked").first();
  await expect(worked).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("picks the bed dry the longest")).toHaveCount(0);

  await page.keyboard.press("Control+f");
  const find = page.getByRole("searchbox", { name: "Find in this conversation" });
  await expect(find).toBeFocused();
  await find.fill("dry the longest");
  const count = page.locator(".find-count");
  // Only in the test run's output.
  await expect(count).toHaveText("1 of 1");
  // The current match's turn and row unfolded, and the words are marked.
  await expect(worked).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await marked(page)).current).toBe(1);
  expect((await marked(page)).text.toLowerCase()).toBe("dry the longest");

  // Every match is marked once its row is open. Enter goes to the next, Shift+Enter back.
  await find.fill("driestbed");
  // In the file it wrote, the edit, the test output and the reply.
  await expect(count).toHaveText(/^\d of 4$/);
  const first = await count.textContent();
  await find.press("Enter");
  await expect(count).not.toHaveText(first!);
  // Each one is marked as it's reached, in whichever row it sits.
  await expect.poll(async () => (await marked(page)).text).toBe("driestBed");
  await find.press("Shift+Enter");
  await expect(count).toHaveText(first!);
  await page.getByRole("button", { name: "Previous match" }).click();
  await expect(count).not.toHaveText(first!);
  await expect.poll(async () => (await marked(page)).current).toBe(1);
  expect((await marked(page)).text).toBe("driestBed");

  // Words found nowhere say so.
  await find.fill("marigolds");
  await expect(count).toHaveText("No matches");
  await expect.poll(async () => (await marked(page)).all).toBe(0);

  // Esc closes the bar and takes the marks away.
  await find.fill("north");
  await expect(count).toHaveText(/ of /);
  await find.press("Escape");
  await expect(find).toHaveCount(0);
  expect(await marked(page)).toEqual({ all: 0, current: 0, text: "" });

  // The header's search button and the palette open it too.
  await page.getByRole("button", { name: "Find in this conversation" }).click();
  await expect(find).toBeFocused();
  await expect(find).toHaveValue("north");
  await page.getByRole("button", { name: "Close find" }).click();
  // On a slow machine too: the palette closes, and Find opens a moment later, after other renders.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 8 });
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("find in this");
  await page.getByRole("option", { name: /Find in this conversation/ }).click();
  await expect(find).toBeFocused();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
});
