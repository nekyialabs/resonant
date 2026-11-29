import { test, expect, type Page } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Speed while Claude writes: a session with 60 saved turns (360 transcript lines, with commands,
// edits and code blocks), then a reply streamed as 1,200 small chunks over 10 seconds. Counts
// frames and long tasks while it streams, on a desktop and with the CPU slowed 4x (about a phone).
//
// The budget is loose enough for a busy CI runner; the numbers are printed so a change that makes
// streaming slower shows up. RESONANT_BENCH=1 prints them without failing, for measuring by hand.

test.describe.configure({ mode: "serial" });
test.skip(({ browserName }) => browserName !== "chromium", "CPU throttling needs Chromium");

interface Run {
  fps: number;
  frames: number;
  slowFrames: number;
  blockedMs: number;
  worstMs: number;
  seconds: number;
}

/** Watch frames and long tasks from the moment the streamed reply shows until it's done. */
async function measure(page: Page, prompt: string): Promise<Run> {
  await page.evaluate(() => {
    const w = window as unknown as { __bench: { frames: number[]; tasks: number[]; on: boolean; done: boolean } };
    const b = (w.__bench = { frames: [], tasks: [], on: false, done: false });
    new PerformanceObserver((list) => {
      if (b.on) for (const e of list.getEntries()) b.tasks.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
    let last = 0;
    const tick = (t: number) => {
      const streaming = Boolean(document.querySelector(".streaming"));
      if (streaming && !b.on) {
        b.on = true;
        last = t;
      } else if (b.on && streaming) {
        b.frames.push(t - last);
        last = t;
      } else if (b.on && !streaming) {
        b.on = false;
        b.done = true;
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await composer(page).fill(prompt);
  await composer(page).press("Enter");
  await page.waitForFunction(() => (window as unknown as { __bench: { done: boolean } }).__bench.done, null, { timeout: 120_000, polling: 250 });
  const b = await page.evaluate(() => (window as unknown as { __bench: { frames: number[]; tasks: number[] } }).__bench);
  const total = b.frames.reduce((a, x) => a + x, 0);
  return {
    fps: Math.round((b.frames.length / total) * 1000 * 10) / 10,
    frames: b.frames.length,
    slowFrames: b.frames.filter((f) => f > 50).length,
    blockedMs: Math.round(b.tasks.reduce((a, x) => a + Math.max(0, x - 50), 0)),
    worstMs: Math.round(Math.max(0, ...b.frames)),
    seconds: Math.round(total / 100) / 10,
  };
}

/** How far the conversation is from its bottom, in pixels. */
const fromBottom = (page: Page) => page.locator(".scroll").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

test("streaming a long reply keeps frames coming in a long session", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("bench seed 60");
  await box.press("Enter");
  await expect(page.getByText("Seeded.")).toBeVisible();
  // Open it again, so the 360 lines come from the saved history as they would for a long session.
  await page.reload();
  await expect(page.locator(".a-msg").filter({ hasText: "Done with turn 59" })).toBeVisible();
  // The page loads the newest 300 lines: 50 turns.
  await expect(page.locator(".worked")).toHaveCount(50, { timeout: 15_000 });

  // Opened at the bottom, though most messages above aren't drawn until scrolled to.
  await expect.poll(() => fromBottom(page)).toBeLessThan(80);

  const desktop = await measure(page, "stream long");
  await expect(page.locator(".a-msg").last()).toContainText("That's the whole plan.");
  // Kept at the bottom while it streamed, and the finished reply is drawn whole, code coloured.
  await expect.poll(() => fromBottom(page)).toBeLessThan(80);
  await expect(page.locator(".a-msg").last().locator(".code-block")).toHaveCount(await page.locator(".a-msg").last().locator("pre").count());
  await expect(page.locator(".a-msg").last().locator("pre code.hljs").first()).toBeVisible();
  await expect(page.locator(".a-msg").last().locator("table").first()).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const phone = await measure(page, "stream long");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await expect(page.locator(".a-msg").last()).toContainText("That's the whole plan.");

  console.log(`[speed] desktop ${JSON.stringify(desktop)}`);
  console.log(`[speed] phone-class (4x slower CPU) ${JSON.stringify(phone)}`);
  if (process.env.RESONANT_BENCH) return;
  // Loose budgets: today's numbers are well inside them, and the old way of streaming was not.
  // Measured on a cloud container, before: 21 and 4.6 fps; after: 60 and 28-44 fps.
  expect(desktop.fps, "frames per second on a desktop").toBeGreaterThan(35);
  expect(desktop.worstMs, "worst frame on a desktop, ms").toBeLessThan(300);
  expect(phone.fps, "frames per second with a 4x slower CPU").toBeGreaterThan(12);
});

test("a session longer than 300 messages shows the earlier ones on request, and a search hit back there is found", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("bench seed 60");
  await box.press("Enter");
  await expect(page.getByText("Seeded.")).toBeVisible();
  await page.reload();
  await expect(page.locator(".worked")).toHaveCount(50, { timeout: 15_000 });
  await expect.poll(() => fromBottom(page)).toBeLessThan(80);

  // The rest is a button away, and the view stays where it was.
  const more = page.getByRole("button", { name: /Show \d+ earlier messages/ });
  await more.scrollIntoViewIfNeeded();
  // Messages scrolled into view get drawn at their real height over a frame or two.
  await page.waitForTimeout(300);
  const before = await page.locator(".a-msg").filter({ hasText: "Done with turn 11." }).boundingBox();
  await more.click();
  await expect(page.locator(".worked")).toHaveCount(60);
  await expect(more).toHaveCount(0);
  await expect(page.locator(".u-msg").filter({ hasText: "Turn 1: tidy" })).toHaveCount(1);
  const after = await page.locator(".a-msg").filter({ hasText: "Done with turn 11." }).boundingBox();
  expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(40);

  // Back to 300, then search for something in turn 2: the page loads the rest to show it.
  await page.reload();
  await expect(page.locator(".worked")).toHaveCount(50, { timeout: 15_000 });
  // The sidebar's search finds it in the messages; its row opens the session at that message.
  await page.getByRole("textbox", { name: /Search sessions/ }).fill("dryness2(bed");
  await page.locator(".row").filter({ hasText: "dryness2(" }).first().click();
  await expect(page.locator(".worked")).toHaveCount(60);
  await expect(page.locator(".found")).toBeVisible();
  await expect(page.locator(".found")).toContainText("Done with turn 2.");
});
