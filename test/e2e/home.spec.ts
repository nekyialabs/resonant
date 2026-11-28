import { test, expect } from "@playwright/test";
import { composer, signIn, savedSession } from "./helpers";

// Home and Command: the empty Home, leaving and removing a note, your card, a countdown,
// and an approval answered from Command.

test.describe.configure({ mode: "serial" });

test("Home opens from the sidebar, and a note can be left and removed for good", async ({ page }) => {
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await expect(page.locator(".tile.mantel")).toBeVisible();
  await expect(page.getByText("Claude is here.")).toBeVisible();

  const box = page.getByLabel("Note for Claude");
  await box.fill("Back in ten.");
  await page.getByRole("button", { name: "Leave the note" }).click();
  await expect(page.locator(".hm-nt", { hasText: "Back in ten." })).toBeVisible();
  await page.locator(".hm-nt", { hasText: "Back in ten." }).getByRole("button", { name: "More for this note" }).click();
  await page.getByRole("menuitem", { name: "Remove for good" }).click();
  await expect(page.locator(".hm-nt", { hasText: "Back in ten." })).toHaveCount(0);
  await page.reload();
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await expect(page.locator(".tile.notes")).toBeVisible();
  await expect(page.locator(".hm-nt", { hasText: "Back in ten." })).toHaveCount(0);
});

test("an audio note is heard, and what was heard shows under it", async ({ page }) => {
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await page.locator(".hm-compose input[type=file]").setInputFiles({ name: "garden.wav", mimeType: "audio/wav", buffer: Buffer.from("RIFF not really audio") });
  await page.getByLabel("Note for Claude").fill("Listen to the garden");
  await page.getByRole("button", { name: "Leave the note" }).click();
  const note = page.locator(".hm-nt", { hasText: "Listen to the garden" });
  await expect(note.locator(".hm-heard")).toContainText("dog (bark) at 0:06");
  // What was said, written down, starts hidden; Expand text shows it, with when each part starts.
  await expect(note.locator(".heard-words")).not.toContainText("tomatoes");
  await note.getByRole("button", { name: "Expand text" }).click();
  await expect(note.locator(".heard-words")).toContainText("0:00The tomatoes need water before the rain.");
  await expect(note.locator(".heard-words")).toContainText("0:08Can you check the beds?");
  await note.getByRole("button", { name: "More for this note" }).click();
  await page.getByRole("menuitem", { name: "Remove for good" }).click();
  await expect(note).toHaveCount(0);
});

test("a note carries a picture, stays up when pinned, and says who took it down", async ({ page }) => {
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  // A 1×1 PNG.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
  await page.locator(".hm-compose input[type=file]").setInputFiles({ name: "sky.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".hm-pending.pic")).toContainText("sky.png");
  await page.getByLabel("Note for Claude").fill("The sky tonight");
  await page.getByRole("button", { name: "Leave the note" }).click();
  const note = page.locator(".hm-nt", { hasText: "The sky tonight" });
  await expect(note.locator(".hm-pic img")).toBeVisible();
  await note.getByRole("button", { name: "Open the picture, sky.png" }).click();
  await expect(page.locator("dialog.fv img")).toBeVisible();
  await page.keyboard.press("Escape");

  await note.getByRole("button", { name: "More for this note" }).click();
  await page.getByRole("menuitem", { name: "Pin to the wall" }).click();
  await expect(note.locator(".pin-rec")).toContainText("Pinned by you");
  // A pinned note can't be removed until it's taken down.
  await note.getByRole("button", { name: "More for this note" }).click();
  await expect(page.getByRole("menuitem", { name: "Remove for good" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Take it down" }).click();
  await expect(note.locator(".m.rec")).toContainText("taken down by you");
  await note.getByRole("button", { name: "More for this note" }).click();
  await page.getByRole("menuitem", { name: "Remove for good" }).click();
  await expect(note).toHaveCount(0);
});

test("Claude's orb is a flowing light: its colours and energy show, each energy moves its own way, and Reduce Motion stills it", async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  const setOrb = async (orb: Record<string, unknown> | null) => expect((await page.request.patch("/api/home/mantel", { data: { orb } })).ok()).toBe(true);
  const orb = page.locator(".tile.mantel .hm-orbs > .hm-orbwrap .lorb");
  const canvas = orb.locator("canvas");
  // Two pictures of the orb a moment apart: the same when it's still, different when it moves.
  const moves = async (gap = 700) => {
    const a = await canvas.screenshot();
    await page.waitForTimeout(gap);
    return !a.equals(await canvas.screenshot());
  };

  // Sage's orb: amber with lavender.
  await setOrb({ colors: ["amber", "lavender"], energy: "lively" });
  await expect(orb).toHaveAttribute("data-colors", "amber+lavender");
  await expect(orb).toHaveAttribute("data-energy", "lively");
  await expect(orb).not.toHaveClass(/flat/); // drawn by WebGL, not the still fallback
  // It draws light in the middle, warm (amber) or lavender: read the middle of a picture of it.
  const png = (await canvas.screenshot()).toString("base64");
  const [r, g, b] = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = `data:image/png;base64,${src}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext("2d")!;
    x.drawImage(img, 0, 0);
    const d = x.getImageData(Math.floor(img.width / 2) - 3, Math.floor(img.height / 2) - 3, 6, 6).data;
    const avg = (k: number) => [...d].filter((_, i) => i % 4 === k).reduce((s, v) => s + v, 0) / 36;
    return [avg(0), avg(1), avg(2)];
  }, png);
  const lit = Math.max(r, g, b);
  expect(lit).toBeGreaterThan(120); // light, not the dark room behind
  expect(r).toBeGreaterThan(g * 0.9); // amber or lavender, never green
  expect(await moves()).toBe(true);

  // Every energy is taken, and each one that moves does move.
  for (const energy of ["resting", "calm", "lively", "bright"]) {
    await setOrb({ energy });
    await expect(orb, energy).toHaveAttribute("data-energy", energy);
    if (energy !== "resting") expect(await moves(energy === "calm" ? 1200 : 600), `${energy} moves`).toBe(true);
  }
  // Lively and bright move a lot more than calm in the same time: compare how many pixels change.
  const change = async (gap: number) => {
    const a = await canvas.screenshot();
    await page.waitForTimeout(gap);
    const b = await canvas.screenshot();
    let d = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) d++;
    return d;
  };
  await setOrb({ energy: "calm" });
  const calm = await change(500);
  await setOrb({ energy: "bright" });
  await page.waitForTimeout(300);
  const bright = await change(500);
  expect(bright).toBeGreaterThan(calm);

  // Every colour, alone and as a pair.
  for (const colors of [["teal"], ["rose", "violet"], ["red", "gold"], ["white", "lavender"]]) {
    await setOrb({ colors });
    await expect(orb).toHaveAttribute("data-colors", colors.join("+"));
  }

  // Reduce Motion: it holds one still frame, and keeps its colours.
  await setOrb({ colors: ["amber", "lavender"], energy: "bright" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(300);
  expect(await moves()).toBe(false);
  await expect(orb).toHaveAttribute("data-colors", "amber+lavender");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForTimeout(200);
  expect(await moves()).toBe(true);

  // Cleared, it's plain amber and calm again.
  await setOrb(null);
  await expect(orb).toHaveAttribute("data-colors", "amber");
  await expect(orb).toHaveAttribute("data-energy", "calm");
});

test("your own orb sits beside Claude's, and only you set it", async ({ page }) => {
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await page.getByRole("button", { name: "Set your orb and face" }).click();
  const editor = page.getByRole("dialog", { name: "Your orb" });
  await editor.getByRole("button", { name: "teal", exact: true }).click();
  await editor.getByRole("button", { name: "Second colour gold" }).click();
  await editor.getByRole("button", { name: "bright", exact: true }).click();
  await expect(editor.locator(".lorb")).toHaveAttribute("data-colors", "teal+gold");
  await expect(editor.getByText("A quick swirl, a brighter pulse, more glow.")).toBeVisible();
  await editor.getByPlaceholder(/kaomoji/).fill("(˶ᵔ ᵕ ᵔ˶)");
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(editor).toHaveCount(0);
  const mine = page.getByRole("button", { name: "you: your orb and face. Change them" });
  await expect(mine.locator(".lorb")).toHaveAttribute("data-colors", "teal+gold");
  await expect(mine.locator(".lorb")).toHaveAttribute("data-energy", "bright");
  await expect(mine).toContainText("(˶ᵔ ᵕ ᵔ˶)");
  // No second colour: it flows in shades of one.
  await mine.click();
  await page.getByRole("dialog", { name: "Your orb" }).getByRole("button", { name: "No second colour" }).click();
  await page.getByRole("dialog", { name: "Your orb" }).getByRole("button", { name: "Done" }).click();
  await expect(mine.locator(".lorb")).toHaveAttribute("data-colors", "teal");
  await mine.click();
  await page.getByRole("dialog", { name: "Your orb" }).getByRole("button", { name: "Clear" }).click();
  await expect(page.getByRole("button", { name: "Set your orb and face" })).toBeVisible();
});

test("your card and a countdown are saved", async ({ page }) => {
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await page.getByRole("button", { name: "Edit your card" }).click();
  await page.locator(".hm-f", { hasText: "energy" }).locator("input").fill("good, actually");
  await page.getByRole("button", { name: "Save your card" }).click();
  await expect(page.locator(".hm-f", { hasText: "good, actually" })).toBeVisible();

  await page.getByRole("button", { name: "Add or remove countdowns" }).click();
  await page.getByLabel("What", { exact: true }).fill("Holiday");
  await page.getByLabel("Date").fill("2099-01-01");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator(".countdown")).toContainText("Holiday");
});

test("an approval waiting in a session can be answered from Command", async ({ page }) => {
  await signIn(page);
  await (await savedSession(page, "Plan the tomato beds")).click();
  await expect(composer(page)).toBeVisible();
  const ran = page.getByText("Ran it: hello from the fake.");
  await composer(page).fill("Water them now, permission?");
  await composer(page).press("Enter");
  await expect(page.getByRole("button", { name: "Allow", exact: true }).first()).toBeVisible();
  // Count once the session's history is surely in (the new turn comes after it): an earlier
  // test may have left a "Ran it" there, and counting before it loads made this flaky.
  const before = await ran.count();

  await page.locator(".home-nav", { hasText: "Command" }).click();
  const row = page.locator(".nrow", { hasText: "Run a command" });
  await expect(row).toBeVisible();
  await expect(page.locator(".home-nav", { hasText: "Command" }).locator(".cnt")).toHaveText("1");
  await row.getByRole("button", { name: "Allow" }).click();
  await expect(row).toHaveCount(0);
  await page.locator(".hm-row", { hasText: "Plan the tomato beds" }).click();
  await expect(ran).toHaveCount(before + 1);
});
