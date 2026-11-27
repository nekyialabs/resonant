import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Voice messages from the message box. Chromium's fake microphone (a steady beep) stands in for
// a real one, and says yes to the permission prompt by itself.
test.use({
  launchOptions: {
    executablePath: process.env.CLOD_BROWSER || undefined,
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  },
});

test("record a voice message, play it back, send it; Claude gets what Clod heard and it plays in the chat", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByRole("button", { name: "Record a voice message" }).click();
  const pill = page.getByRole("group", { name: "Recording a voice message" });
  await expect(pill).toBeVisible();
  await expect(pill.getByRole("timer")).toHaveText("0:01", { timeout: 5_000 });
  await pill.getByRole("button", { name: "Done: keep the recording" }).click();
  await expect(pill).toHaveCount(0);
  const waiting = page.getByRole("list", { name: "Attached files" });
  await expect(waiting).toContainText("Voice message");
  await expect(waiting.getByRole("button", { name: "Play the voice message" })).toBeVisible();
  // Plain text alongside it.
  await page.getByPlaceholder("Describe what you want Claude to do").fill("Listen to this");
  await page.getByPlaceholder("Describe what you want Claude to do").press("Enter");

  const heard = page.locator(".msg-heard", { hasText: "Voice message" });
  await expect(heard.locator(".msg-heard-what")).toContainText("mostly speech");
  const player = heard.locator(".sent-audio.mine");
  await expect(player).toBeVisible();
  // The machine kept it, and serves it back to play.
  const src = await player.locator("audio").getAttribute("src");
  expect(src).toMatch(/^\/api\/chat-audio\/[0-9a-f-]{12}\.webm$/);
  const res = await page.request.get(src!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("audio/webm");
  expect((await res.body()).length).toBeGreaterThan(500);
  await expect(page.getByText("You said: Listen to this")).toBeVisible();
});

test("Esc throws a recording away; Send while recording sends it at once", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByRole("button", { name: "Record a voice message" }).click();
  const pill = page.getByRole("group", { name: "Recording a voice message" });
  await expect(pill.getByRole("button", { name: "Done: keep the recording" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(pill).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Attached files" })).toHaveCount(0);

  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(pill.getByRole("timer")).toHaveText("0:01", { timeout: 5_000 });
  await page.getByRole("button", { name: "Send the voice message" }).click();
  await expect(page.locator(".msg-heard", { hasText: "Voice message" }).locator(".sent-audio.mine")).toBeVisible();
  await expect(page.getByRole("list", { name: "Attached files" })).toHaveCount(0);
});

test("a blocked microphone says how to allow it", async ({ page, context }) => {
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Allow it for this site" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Recording a voice message" })).toHaveCount(0);
});

test("Settings › General chooses how voice messages are heard on a machine", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "General" }).first().click();
  const pick = page.getByRole("button", { name: "Voice messages" });
  await expect(pick).toContainText("Just the words");
  await pick.click();
  await page.getByRole("option", { name: "Full listening" }).click();
  await expect(pick).toContainText("Full listening");
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).voiceListening).toBe("full");
  await pick.click();
  await page.getByRole("option", { name: "Just the words" }).click();
  await expect.poll(async () => (await (await page.request.get("/api/settings")).json()).voiceListening).toBe("words");
});
