import { test, expect, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Listening to the agent: Play under a reply asks Resonant for the words in the agent's voice and
// plays them in place. The quieter row keeps Play, Copy, React and Reply; the rest lives in one ⋯
// menu that opens as a small menu under the mouse. The voice server isn't here, so /api/speak is
// answered by the page test itself.

/** Two seconds of quiet as a WAV, standing in for the voice. */
function quiet(seconds = 2, rate = 8000): Buffer {
  const data = Buffer.alloc(seconds * rate * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

async function speakWith(page: Page, ready: boolean) {
  const asked: string[] = [];
  await page.route("**/api/speak", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: ready ? { ready: true } : { ready: false, why: "No voice server is connected." } });
    asked.push((route.request().postDataJSON() as { text: string }).text);
    await new Promise((r) => setTimeout(r, 300));
    return route.fulfill({ body: quiet(), contentType: "audio/wav" });
  });
  return asked;
}

test("Play reads a reply aloud, and the ⋯ menu holds the rest", async ({ page }) => {
  const asked = await speakWith(page, true);
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Say **hello** to the `garden`");
  await box.press("Enter");
  const reply = page.locator(".a-msg").filter({ hasText: "You said: Say" });
  await expect(reply).toBeVisible();

  // The row: Play first, then Copy, React, Reply, and ⋯. Pin and the rest wait in the menu.
  await reply.hover();
  const row = reply.locator(".msg-tools");
  const names = await row.getByRole("button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(names.slice(0, 5)).toEqual([expect.stringMatching(/^Listen to /), "Copy", "React", "Reply", "More"]);
  await expect(row.getByRole("button", { name: /^Pin/ })).toHaveCount(0);

  // Play: it makes the voice, then plays with a bar and the time left; the words carry no markdown.
  await row.getByRole("button", { name: /^Listen to / }).click();
  await expect(reply.locator(".speak-btn.making")).toBeVisible();
  await expect(reply.locator(".speak-btn.playing")).toBeVisible();
  await expect(reply.locator(".speak-time")).toHaveText(/^0:0\d$/);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("Say hello to the garden");
  await reply.getByRole("button", { name: "Pause" }).click();
  await expect(reply.locator(".speak-btn.paused")).toBeVisible();

  // ⋯ with a mouse is a small menu by the button, not a sheet over the conversation.
  await reply.hover();
  await row.getByRole("button", { name: "More" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Pin to this conversation" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Keep as a document" })).toBeVisible();
  await expect(page.locator(".sheet")).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Pin to this conversation" }).click();
  await expect(menu).toHaveCount(0);
  // Pinned, the pin shows in the row so it can be taken off in one click.
  await expect(reply.locator(".msg-tools").getByRole("button", { name: /^Unpin/ })).toBeVisible();
});

test("with no voice set up, there's no Play button at all", async ({ page }) => {
  await speakWith(page, false);
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Quiet please");
  await box.press("Enter");
  const reply = page.locator(".a-msg").filter({ hasText: "You said: Quiet please" });
  await expect(reply).toBeVisible();
  await reply.hover();
  await expect(reply.getByRole("button", { name: "Copy" })).toBeVisible();
  await expect(reply.getByRole("button", { name: /^Listen to / })).toHaveCount(0);
});

/**
 * Choose in a Select. Settings' groups load one by one, and a list closes when anything under it
 * scrolls, so a list opened while the page is still settling is opened again.
 */
async function pick(page: Page, select: string, option: string | RegExp) {
  const opt = page.getByRole("option", { name: option });
  await expect(async () => {
    if (!(await opt.isVisible())) await page.getByRole("button", { name: select }).click();
    await opt.click({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

test("Settings › Hearing › Speaking: choose ElevenLabs with your own key and voice, or switch speaking off", async ({ page }) => {
  await signIn(page);
  try {
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Hearing" }).first().click();
    await expect(page.getByRole("heading", { name: "Speaking" })).toBeVisible();
    const who = page.getByRole("button", { name: "Who speaks" });
    await expect(who).toContainText("Voice server");

    await pick(page, "Who speaks", "ElevenLabs");
    await expect(page.getByText("Uses your own ElevenLabs account")).toBeVisible();
    // Try waits for a key and a voice.
    await expect(page.getByRole("button", { name: "Try the voice" })).toBeDisabled();
    const key = page.getByRole("textbox", { name: "ElevenLabs API key" });
    await key.fill("sk_e2e_secret_key");
    await key.press("Enter");
    await expect(page.getByText(/^Saved on .*\. Paste a new one to replace it\.$/)).toBeVisible();
    await expect(key).toHaveValue("");
    const voiceId = page.getByRole("textbox", { name: "ElevenLabs voice id" });
    await voiceId.fill("not a voice!");
    await voiceId.press("Enter");
    await expect(page.getByText(/doesn't look like an ElevenLabs voice id/)).toBeVisible();
    await voiceId.fill("Voice123abc");
    await voiceId.press("Enter");
    await expect(page.getByRole("button", { name: "Try the voice" })).toBeEnabled();
    await pick(page, "ElevenLabs model", /Flash v2\.5/);

    // Kept on the machine; the page is told a key is saved, never the key.
    const kept = await page.evaluate(() => fetch("/api/speaking").then((r) => r.text()));
    expect(kept).not.toContain("sk_e2e_secret_key");
    expect(JSON.parse(kept)).toMatchObject({ choice: "elevenlabs", elevenlabs: { hasKey: true, voiceId: "Voice123abc", model: "eleven_flash_v2_5" } });
    await page.reload();
    await expect(page.getByText("Pick up where you left off")).toBeVisible();
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Hearing" }).first().click();
    await expect(page.getByRole("textbox", { name: "ElevenLabs voice id" })).toHaveValue("Voice123abc");

    // Off: no Play button, and no Try.
    await pick(page, "Who speaks", "Off");
    await expect(page.getByText(/No Play button under replies/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Try the voice" })).toHaveCount(0);
    expect(await page.evaluate(() => fetch("/api/speak").then((r) => r.json()))).toMatchObject({ ready: false, why: expect.stringMatching(/switched off/) });
  } finally {
    // Back as it was, for the other tests.
    await page.evaluate(() =>
      fetch("/api/speaking", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice: "voice-server", elevenlabs: { key: "", voiceId: "" } }),
      }),
    );
  }
});
