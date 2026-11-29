import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Files Claude sends with send_file: a picture inline that opens full screen, a PDF card,
// a song that plays in place, and a file that couldn't be sent. In a session of their own.

test.describe.configure({ mode: "serial" });

test("Claude sends a picture, a PDF and a song; the picture opens full screen and closes", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Please send me the file photo.jpg");
  await box.press("Enter");

  // The picture shows in the conversation, as the file itself.
  const thumb = page.locator(".sent-img img");
  await expect(thumb).toBeVisible();
  await expect(thumb).toHaveAttribute("src", /^\/api\/sent\/[a-f0-9]{24}\/photo\.jpg$/);
  await expect.poll(() => thumb.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1200);
  await expect(page.getByText("Here it is, as promised.")).toBeVisible();
  const download = page.locator(".sent-img").getByRole("link", { name: "Download photo.jpg" });
  await expect(download).toHaveAttribute("href", /\?download=1$/);

  // Open it full screen: a real <img> of the file, with Download and Close; Esc closes.
  await thumb.click();
  const viewer = page.getByRole("dialog", { name: "photo.jpg" });
  await expect(viewer).toBeVisible();
  await expect(viewer.locator("img.fv-img")).toHaveAttribute("src", /\/api\/sent\/[a-f0-9]{24}\/photo\.jpg$/);
  await expect(viewer.getByRole("link", { name: "Download photo.jpg" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  // And the close button, and a click beside the picture.
  await thumb.click();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toHaveCount(0);
  await thumb.click();
  await page.mouse.click(20, 400);
  await expect(viewer).toHaveCount(0);

  // A PDF is a card that opens; a song plays in place.
  await composer(page).fill("Please send me the file garden-plan.pdf");
  await composer(page).press("Enter");
  const card = page.locator(".sent-card.pdf");
  await expect(card).toContainText("garden-plan.pdf");
  await expect(card).toContainText("PDF · 19 KB");
  await card.locator(".sent-main").click();
  const pdf = page.getByRole("dialog", { name: "garden-plan.pdf" });
  await expect(pdf.locator("iframe.fv-pdf")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pdf).toHaveCount(0);

  await composer(page).fill("Please send me the file song.mp3");
  await composer(page).press("Enter");
  // Resonant's own player: a play button, the length, and a waveform to seek on.
  const player = page.locator(".sent-audio");
  await expect(player.getByRole("button", { name: "Play song.mp3" })).toBeVisible();
  await expect(player.locator(".d")).toHaveText("0:04");
  await player.getByRole("slider", { name: "Position in song.mp3" }).click();
  await expect(player.locator(".d")).toHaveText(/^0:0\d \/ 0:04$/);
  await expect(player.getByRole("link", { name: "Download song.mp3" })).toBeVisible();

  // Several pictures at once: one grid of square tiles; the viewer goes through them.
  await composer(page).fill("Please send me the files morning.jpg dusk.jpg garden.jpg photo.jpg");
  await composer(page).press("Enter");
  const grid = page.locator(".sent-grid");
  await expect(grid.locator(".sent-tile")).toHaveCount(4);
  await expect(page.locator(".sent-grid-cap")).toContainText("4 pictures");
  await grid.locator(".sent-tile").nth(1).click();
  const many = page.getByRole("dialog", { name: "dusk.jpg" });
  await expect(many).toContainText("2 of 4");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: "garden.jpg" })).toContainText("3 of 4");
  await page.getByRole("button", { name: "Previous picture" }).click();
  await expect(page.getByRole("dialog", { name: "dusk.jpg" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // A file that isn't there says so.
  await composer(page).fill("Please send me the file nope.zip");
  await composer(page).press("Enter");
  await expect(page.locator(".mini-card.fail").filter({ hasText: "Couldn't send nope.zip" })).toContainText("There's no file at");

  // After a reload the cards come back from the saved conversation.
  await page.reload();
  await expect(page.locator(".sent-img img")).toBeVisible();
  await expect(page.locator(".sent-card.pdf")).toBeVisible();
  await expect(page.locator(".sent-grid .sent-tile")).toHaveCount(4);
});
