import { test, expect } from "@playwright/test";
import { composer, PASSWORD } from "./helpers";

// On a phone, the session list is a drawer behind the Sessions button, and a session fills
// the screen.

test("on a phone, the drawer opens a session, which sends, and the drawer comes back", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  // Earlier tests (and their retries) add sessions, which can fold this one under "Show more".
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  // The list loads after the drawer opens: wait for it, or the loop finds nothing to unfold yet.
  await expect(list.getByText("Plan the tomato beds").or(more).first()).toBeVisible();
  while (await more.count()) await more.first().click();
  await list.getByText("Plan the tomato beds").scrollIntoViewIfNeeded();
  await expect(list.getByText("Plan the tomato beds")).toBeInViewport();
  await list.getByText("Plan the tomato beds").click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
  await composer(page).fill("Hello from a phone");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(page.getByText("You said: Hello from a phone")).toBeVisible();
  // Nothing on the page is wider than the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Sessions", exact: true }).first().click();
  await expect(list.getByText("Plan the tomato beds")).toBeInViewport();
});

test("on a phone, a picture Claude sends opens full screen, and a swipe down closes it", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Sessions" }).first().click();
  // In the folder that has photo.jpg, whichever folder earlier tests left as the latest.
  await page.getByRole("button", { name: "New session in garden-app" }).click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Please send me the file photo.jpg");
  await page.getByRole("button", { name: /^(send|start)/i }).first().click();
  const thumb = page.locator(".sent-img img");
  await expect(thumb).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await thumb.click();
  const viewer = page.getByRole("dialog", { name: "photo.jpg" });
  const img = viewer.locator("img.fv-img");
  await expect(img).toBeVisible();
  // A long press must reach the picture itself, so the phone offers Save to Photos.
  expect(await img.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-touch-callout") || "default")).not.toBe("none");
  await expect(viewer.getByRole("status")).toHaveText("Press and hold the picture to save it");
  // Swipe down on the picture: it follows the finger, then closes.
  const box2 = (await img.boundingBox())!;
  const x = box2.x + box2.width / 2;
  const y = box2.y + box2.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x, y + i * 25);
  await page.mouse.up();
  await expect(viewer).toHaveCount(0);
});

test("on a phone, Claude's question card fits the screen and takes a tap", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  // The list loads after the drawer opens: wait for it, or the loop finds nothing to unfold yet.
  await expect(list.getByText("Plan the tomato beds").or(more).first()).toBeVisible();
  while (await more.count()) await more.first().click();
  await list.getByText("Plan the tomato beds").scrollIntoViewIfNeeded();
  await list.getByText("Plan the tomato beds").click();
  await composer(page).fill("A question from a phone");
  await page.getByRole("button", { name: /^send/i }).first().click();
  const card = page.getByRole("form", { name: "Claude asks" });
  await card.getByRole("radio", { name: /North bed/ }).tap();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await card.getByRole("button", { name: "Send answer" }).tap();
  await expect(page.getByText("You answered: North bed", { exact: true })).toBeVisible();
});

test("on a phone, the session header keeps room for the title and the chips live in the details sheet", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  // The list loads after the drawer opens: wait for it, or the loop finds nothing to unfold yet.
  await expect(list.getByText("Plan the tomato beds").or(more).first()).toBeVisible();
  while (await more.count()) await more.first().click();
  await list.getByText("Plan the tomato beds").scrollIntoViewIfNeeded();
  await list.getByText("Plan the tomato beds").click();
  await composer(page).fill("Header check");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(page.getByText("You said: Header check")).toBeVisible();
  const bar = page.locator(".topbar");
  // Whose move it is sits under the title, and the cost chip stays out of the bar.
  await expect(bar.locator(".heading-path .heading-status")).toBeVisible();
  await expect(bar.locator(".top-status")).toBeHidden();
  await expect(bar.locator(".usage-chip:not(.ctx-chip)")).toBeHidden();
  const title = await bar.locator(".heading").boundingBox();
  expect(title!.width).toBeGreaterThan(180);
  // The cost is a row in the details sheet instead.
  await page.getByRole("button", { name: /^Session details/ }).click();
  const sheet = page.getByRole("dialog", { name: "Session details" });
  await sheet.getByRole("button", { name: /Cost so far/ }).click();
  await expect(sheet.getByText("API-equivalent estimate")).toBeVisible();
});

// Replying on a phone. The phone's own menu (Copy, Look Up, Share) comes up by the words you
// select, so Resonant's Reply for those words waits just above the message box instead.

async function openTomatoBeds(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  // The list loads after the drawer opens: wait for it, or the loop finds nothing to unfold yet.
  await expect(list.getByText("Plan the tomato beds").or(more).first()).toBeVisible();
  while (await more.count()) await more.first().click();
  await list.getByText("Plan the tomato beds").scrollIntoViewIfNeeded();
  await list.getByText("Plan the tomato beds").click();
}

/** Select some words in a message, as a long press and a drag of the handles would. */
async function selectWords(page: import("@playwright/test").Page, inText: string, words: string, where = ".a-prose") {
  await page.evaluate(
    ([inText, words, where]) => {
      const body = [...document.querySelectorAll(where)].filter((e) => e.textContent?.includes(inText)).pop()!;
      const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
        const i = n.data.indexOf(words);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + words.length);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(r);
        return;
      }
      throw new Error(`"${words}" isn't in one piece of text`);
    },
    [inText, words, where],
  );
}

test("on a phone, words selected in Claude's reply get a Reply, which quotes just those words", async ({ page }) => {
  await openTomatoBeds(page);
  await composer(page).fill("Pick a phrase from the middle of this");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(page.getByText("You said: Pick a phrase from the middle of this")).toBeVisible();

  const reply = page.getByRole("button", { name: /^Reply to the words you selected in Claude/ });
  await selectWords(page, "You said: Pick a phrase", "phrase from the middle");
  await expect(reply).toBeVisible();
  await expect(reply).toContainText("“phrase from the middle”");
  // It sits above the message box, clear of the words (where the phone's own menu goes).
  const pill = (await reply.boundingBox())!;
  const box = (await page.locator(".composer-wrap .composer").boundingBox())!;
  expect(pill.y + pill.height).toBeLessThanOrEqual(box.y);
  // A thumb-sized target (its real size, not mid-way through it growing in).
  expect(await reply.evaluate((el) => (el as HTMLElement).offsetHeight)).toBeGreaterThanOrEqual(40);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // A tap on a phone clears the selection before it lands: the button must still take it.
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await reply.tap();
  const strip = page.locator(".reply-strip");
  await expect(strip).toContainText("Replying to Claude");
  await expect(strip).toContainText("“phrase from the middle”");
  await expect(reply).toHaveCount(0);
  // The keyboard comes up: the box has the caret straight away.
  await expect(composer(page)).toBeFocused();

  await composer(page).fill("Why that part?");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(strip).toHaveCount(0);
  // Claude is told it's those words, and the page shows them above the message.
  await expect(page.getByText('of="part of your message">phrase from the middle</resonant-reply>', { exact: false })).toBeVisible();
  const asked = page.locator(".u-msg").filter({ hasText: "Why that part?" });
  await expect(asked.locator(".reply-quote")).toContainText("“phrase from the middle”");
});

test("on a phone, selecting words in your own message replies to yours, and going away takes the button", async ({ page }) => {
  await openTomatoBeds(page);
  await composer(page).fill("Some words of mine to quote");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(page.getByText("You said: Some words of mine to quote")).toBeVisible();
  const reply = page.getByRole("button", { name: /^Reply to the words you selected in your message/ });
  await selectWords(page, "Some words of mine to quote", "words of mine", ".u-bub");
  await expect(reply).toBeVisible();
  // Tapping away (the selection goes, and nothing presses the button): it goes too.
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await expect(reply).toHaveCount(0);
  // Words that run past one message aren't a reply to either.
  await page.evaluate(() => {
    const text = (el: Element) => document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
    const bodies = [...document.querySelectorAll(".a-prose, .u-bub")].slice(-2);
    const r = document.createRange();
    r.setStart(text(bodies[0]), 0);
    r.setEnd(text(bodies[1]), 3);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(r);
  });
  await page.waitForTimeout(400);
  await expect(page.locator(".sel-reply")).toHaveCount(0);
});

test("on a phone, Reply on a message opens the keyboard, and the keyboard doesn't hide the message", async ({ page }) => {
  await openTomatoBeds(page);
  for (const n of ["first", "second"]) {
    await composer(page).fill(`Keyboard check ${n}`);
    await page.getByRole("button", { name: /^send/i }).first().click();
    await expect(page.getByText(`You said: Keyboard check ${n}`)).toBeVisible();
  }
  const last = page.locator(".a-msg").filter({ hasText: "You said: Keyboard check second" });
  // On a phone, Regenerate is in the ⋯ sheet, not the row.
  await expect(last.getByRole("button", { name: "Regenerate" })).toBeHidden();
  await last.getByRole("button", { name: "Reply" }).tap();
  await expect(composer(page)).toBeFocused();
  await expect(page.locator(".reply-strip")).toContainText("You said: Keyboard check second");
  // The keyboard takes the bottom of the screen (Android shrinks the page; Resonant does it for iOS).
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: size.height - 330 });
  const view = page.locator(".convo .scroll");
  await expect(async () => {
    const m = (await last.boundingBox())!;
    const v = (await view.boundingBox())!;
    expect(m.y + m.height).toBeLessThanOrEqual(v.y + v.height + 1);
    expect(m.y).toBeGreaterThanOrEqual(v.y - 1);
  }).toPass();
});

test("on a phone, a note with a picture can be left on Home, and its ⋯ opens a sheet to pin it", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Sessions" }).first().click();
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await expect(page.locator(".tile.mantel")).toBeVisible();
  const box = page.getByLabel("Note for Claude");
  await box.scrollIntoViewIfNeeded();
  await box.tap();
  await box.fill("From my phone");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
  await page.locator(".hm-compose input[type=file]").setInputFiles({ name: "garden.png", mimeType: "image/png", buffer: png });
  // The box and its buttons fit the screen, and Leave the note is big enough to tap.
  const send = page.getByRole("button", { name: "Leave the note" });
  const r = (await send.boundingBox())!;
  expect(r.x + r.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(r.height).toBeGreaterThanOrEqual(32);
  await send.tap();
  const note = page.locator(".hm-nt", { hasText: "From my phone" });
  await expect(note.locator(".hm-pic img")).toBeVisible();
  await expect(box).toHaveValue("");
  await note.getByRole("button", { name: "More for this note" }).tap();
  const sheet = page.getByRole("dialog", { name: "Your note" });
  await expect(sheet).toBeVisible();
  // The sheet ignores taps in its first 400 ms (the lift of the finger that opened it).
  await page.waitForTimeout(450);
  await sheet.getByRole("button", { name: "Pin to the wall" }).tap();
  await expect(note.locator(".pin-rec")).toContainText("Pinned by you");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("on a phone, Claude's orb flows in its colours, beside yours, and fits the screen", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Sessions" }).first().click();
  await page.locator(".home-nav", { hasText: "Home" }).click();
  expect((await page.request.patch("/api/home/mantel", { data: { orb: { colors: ["amber", "lavender"], energy: "lively" } } })).ok()).toBe(true);
  expect((await page.request.patch("/api/home/card/orb", { data: { orb: { colors: ["lavender", "rose"] } } })).ok()).toBe(true);
  const orb = page.locator(".tile.mantel .hm-orbs > .hm-orbwrap .lorb");
  await expect(orb).toHaveAttribute("data-colors", "amber+lavender");
  await expect(page.locator(".hm-yours .lorb")).toHaveAttribute("data-colors", "lavender+rose");
  expect(await orb.evaluate((e) => (e as HTMLElement).offsetWidth)).toBe(92);
  const canvas = orb.locator("canvas");
  const a = await canvas.screenshot();
  await page.waitForTimeout(700);
  expect(a.equals(await canvas.screenshot()), "it moves").toBe(false);
  // The glow has room, and nothing on the page is wider than the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect((await page.request.patch("/api/home/mantel", { data: { orb: null } })).ok()).toBe(true);
  expect((await page.request.patch("/api/home/card/orb", { data: { orb: null } })).ok()).toBe(true);
});

test("on a phone, find opens from the details sheet, spans the screen, and steps through matches", async ({ page }) => {
  await openTomatoBeds(page);
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
  // The header keeps its room: no search button there.
  await expect(page.locator(".topbar .find-toggle")).toBeHidden();
  await page.getByRole("button", { name: /^Session details/ }).click();
  await page.getByRole("dialog", { name: "Session details" }).getByRole("button", { name: "Find in this conversation" }).click();
  const find = page.getByRole("searchbox", { name: "Find in this conversation" });
  await expect(find).toBeFocused();
  await find.fill("south");
  await expect(page.locator(".find-count")).toHaveText(/^\d+ of \d+$/);
  await expect.poll(() => page.evaluate(() => CSS.highlights.get("clod-find-current")?.size ?? 0)).toBe(1);
  // The bar fits the screen, and nothing is wider than it.
  const bar = await page.locator(".find-bar").boundingBox();
  const width = page.viewportSize()!.width;
  expect(bar!.x).toBeGreaterThanOrEqual(0);
  expect(bar!.x + bar!.width).toBeLessThanOrEqual(width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Close find" }).click();
  await expect(find).toHaveCount(0);
});

test("on a phone, Settings stacks each control under its words, and the machine picker sits under the title", async ({ page }) => {
  // Two machines, so "Each machine" sections show the machine picker.
  await page.route("**/api/machines", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { machines: Record<string, unknown>[] };
    body.machines.push({ id: "vps", name: "vps", local: false, online: true, url: "https://vps.example", platform: "linux", commit: body.machines[0].commit });
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Sessions" })).toBeAttached();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("clod:settings", { detail: { section: "general" } })));
  const dialog = page.getByRole("dialog", { name: "General" });
  const picker = dialog.getByRole("combobox", { name: "Machine" });
  await expect(picker).toBeVisible();
  // Measured once the sheet has slid in.
  await expect.poll(() => page.locator(".settings").evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === "finished"))).toBe(true);
  // Settings loads on demand, after the phone stylesheet: its phone rules must still win.
  const box = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!;
  const title = await box(dialog.getByRole("heading", { name: "General" }));
  const pick = await box(picker);
  const card = await box(dialog.locator(".st-card").first());
  expect(pick.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
  expect(card.y).toBeGreaterThanOrEqual(pick.y + pick.height);
  // Agent's name: the words, then the field under them, full width.
  const row = dialog.locator(".st-row").filter({ hasText: "Agent's name" });
  const words = await box(row.locator(".st-row-text"));
  const field = await box(row.getByRole("textbox"));
  expect(field.y).toBeGreaterThanOrEqual(words.y + words.height);
  expect(field.width).toBeGreaterThan(words.width - 2);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
