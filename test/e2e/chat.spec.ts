import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// The conversation's extras, in a session of their own so the saved one stays as flows.spec
// expects: react to a reply, reply to it, the context gauge, Regenerate, the thinking switch,
// and jump to a time.

test.describe.configure({ mode: "serial" });

test("react, reply, regenerate: the conversation's extras", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Name the beds");
  await box.press("Enter");
  await expect(page.getByText("You said: Name the beds")).toBeVisible();
  await composer(page).fill("Second thoughts");
  await composer(page).press("Enter");
  const reply = page.locator(".a-msg").filter({ hasText: "You said: Second thoughts" });
  await expect(reply).toBeVisible();

  // The context gauge says how full the window is.
  await expect(page.locator(".ctx-chip")).toHaveText(/\d+%/);
  // Opened, it breaks the window down like /context, and the conversation opens into its parts.
  await page.locator(".ctx-chip").click();
  const card = page.locator(".ctx-card");
  await expect(card.getByRole("meter", { name: "Context window" })).toBeVisible();
  await expect(card.locator(".ctx-line", { hasText: "System prompt" })).toBeVisible();
  await expect(card).toContainText(/Compacts on its own at 167k/);
  await card.getByRole("button", { name: /Conversation/ }).click();
  await expect(card.locator(".ctx-items")).toContainText("Tool results");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);

  // React with a heart: it shows on the reply, and a click takes it back.
  await reply.hover();
  await reply.getByRole("button", { name: "React" }).click();
  await page.getByRole("button", { name: "React ❤️" }).click();
  const mine = reply.getByRole("button", { name: "You reacted ❤️. Take it back" });
  await expect(mine).toBeVisible();
  await mine.click();
  await expect(mine).toHaveCount(0);
  await reply.hover();
  await reply.getByRole("button", { name: "React" }).click();
  await page.getByRole("button", { name: "React 🎉" }).click();
  await expect(reply.getByRole("button", { name: "You reacted 🎉. Take it back" })).toBeVisible();

  // Reply to it: the composer says so, and the sent message carries the quote.
  await reply.hover();
  await reply.getByRole("button", { name: "Reply" }).click();
  await expect(page.locator(".reply-strip")).toContainText("Replying to Claude");
  await composer(page).fill("Why those names?");
  await composer(page).press("Enter");
  await expect(page.locator(".reply-strip")).toHaveCount(0);
  const asked = page.locator(".u-msg").filter({ hasText: "Why those names?" });
  await expect(asked.locator(".reply-quote")).toContainText("You said: Second thoughts");
  await expect(page.locator(".a-msg").last()).toContainText("Why those names?");

  // Regenerate the last reply: it comes again, once.
  const last = page.locator(".a-msg").last();
  await last.hover();
  await last.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Regenerate" }).click();
  await page.locator(".regen-pop").getByRole("button", { name: "Regenerate" }).click();
  await expect(page.locator(".u-msg").filter({ hasText: "Why those names?" })).toHaveCount(1);
  await expect(page.locator(".a-msg").last()).toContainText("Why those names?");
  await expect(page.getByText("Working")).toHaveCount(0);
  await expect(page.locator(".u-msg").filter({ hasText: "Why those names?" })).toHaveCount(1);
  // The reaction on the earlier reply is still there.
  await expect(reply.getByRole("button", { name: "You reacted 🎉. Take it back" })).toBeVisible();
});

test("thinking can be hidden per session, and the clock jumps to a time", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
  const eye = page.getByRole("button", { name: "Hide Claude's thinking" });
  await eye.click();
  await expect(page.getByRole("button", { name: "Show Claude's thinking" })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Show Claude's thinking" }).click();

  await page.getByRole("button", { name: "Jump to a date or time" }).click();
  const card = page.getByRole("dialog", { name: "Jump to a date or time" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Go" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator(".found")).toHaveCount(1);
});

test("audio sent in chat reaches Claude as what Resonant heard", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await page.locator(".bar input[type=file]").setInputFiles({ name: "garden.m4a", mimeType: "audio/mp4", buffer: Buffer.from("not really audio") });
  await expect(page.getByRole("list", { name: "Attached files" })).toContainText("garden.m4a");
  await box.fill("What's in this?");
  await box.press("Enter");
  const heard = page.locator(".msg-heard", { hasText: "garden.m4a" });
  await expect(heard).toBeVisible();
  await expect(heard.locator(".msg-heard-what")).toContainText("mostly speech (75%)");
  await expect(heard.locator(".heard-words")).not.toContainText("Can you check the beds?");
  await heard.getByRole("button", { name: "Expand text" }).click();
  await expect(heard.locator(".heard-words")).toContainText("Can you check the beds?");
  await heard.getByRole("button", { name: "Hide text" }).click();
  await expect(heard.locator(".heard-words")).not.toContainText("Can you check the beds?");
  await expect(page.getByText("You said: What's in this?")).toBeVisible();
});

test("music sent in chat also reaches Claude as a picture of the sound", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await page.locator(".bar input[type=file]").setInputFiles({ name: "tune.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("song, not really audio") });
  await box.fill("What do you see?");
  await box.press("Enter");
  const heard = page.locator(".msg-heard", { hasText: "tune.mp3" });
  await expect(heard.locator(".msg-heard-what")).toContainText("mostly music (97%)");
  const msg = page.locator(".u-msg", { has: heard });
  await expect(msg.locator(".pics img")).toHaveCount(1);
});

test("pictures you attach show as square thumbnails that open full size", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  await page.locator(".bar input[type=file]").setInputFiles([fixture("tall-dark.jpg"), fixture("tall-light.jpg")]);
  await box.fill("Two?");
  await box.press("Enter");
  const msg = page.locator(".u-msg", { hasText: "Two?" });
  const tiles = msg.locator(".pics .sent-tile");
  await expect(tiles).toHaveCount(2);
  // Tall screenshots are cropped to squares, side by side, not stacked full height.
  // Both measured in one go: the message slides in as it appears, so two separate reads can catch it at two heights.
  const [a, b] = await tiles.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
  expect(Math.abs(a.width - a.height)).toBeLessThan(2);
  expect(Math.abs(a.y - b.y)).toBeLessThan(1);
  expect(a.height).toBeLessThan(160);

  // A tap opens the viewer full size; the arrows go to the other one.
  await tiles.nth(1).click();
  const viewer = page.getByRole("dialog", { name: "Picture 2.jpg" });
  await expect(viewer).toContainText("2 of 2");
  // The whole picture, not the crop: taller than it is wide.
  await expect.poll(async () => viewer.locator("img.fv-img").evaluate((i: HTMLImageElement) => i.naturalHeight / i.naturalWidth)).toBeGreaterThan(2);
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("dialog", { name: "Picture 1.jpg" })).toContainText("1 of 2");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("select words in a reply with the mouse, and Reply quotes just those", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("A first word");
  await box.press("Enter");
  await expect(page.getByText("You said: A first word")).toBeVisible();
  await composer(page).fill("Words worth picking out");
  await composer(page).press("Enter");
  const prose = page.locator(".a-prose").filter({ hasText: "You said: Words worth picking out" });
  const reply = page.getByRole("button", { name: /^Reply to the words you selected in Claude/ });
  // Drag across the reply's text, as a mouse does. (Again if the page redrew the reply under it.)
  await expect(async () => {
    const at = (await prose.boundingBox())!;
    await page.mouse.move(at.x + 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width - 2, at.y + at.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(reply).toBeVisible({ timeout: 2000 });
  }).toPass();
  // The press doesn't clear the selection before the click.
  await reply.click();
  await expect(page.locator(".reply-strip")).toContainText("Replying to Claude");
  await expect(page.locator(".reply-strip")).toContainText(/“.*picking out.*”/);
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".reply-strip")).toHaveCount(0);
});
