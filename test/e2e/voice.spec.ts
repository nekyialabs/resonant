import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

// Voice messages from the message box. Chromium's fake microphone (a steady beep) stands in for
// a real one, and says yes to the permission prompt by itself.
test.use({
  launchOptions: {
    executablePath: process.env.RESONANT_BROWSER || undefined,
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  },
});

test("record a voice message, play it back, send it; Claude gets what Resonant heard and it plays in the chat", async ({ page }) => {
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

test("Settings › Hearing chooses how voice messages are heard on a machine", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Hearing" }).first().click();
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

test("Settings › Hearing › Your usual and Tell voices apart are off until switched on", async ({ page }) => {
  await signIn(page);
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Hearing" }).first().click();
  // Not switched on here: that fetches its models.
  await expect(page.getByRole("switch", { name: "Tell voices apart" })).not.toBeChecked();
  const usual = page.getByRole("switch", { name: "Your usual" });
  await expect(usual).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Forget your usual" })).toHaveCount(0);
  await usual.locator("..").click();
  await expect(usual).toBeChecked();
  await expect(page.getByText("Learning: 0 of 5 voice messages.")).toBeVisible();
  await usual.locator("..").click();
  await expect(usual).not.toBeChecked();
  expect(await (await page.request.get("/api/usual")).json()).toEqual({ on: false, notes: 0, enough: 5 });
});

test("a voice note recorded on Home is left and heard (the recorder's own type, with ;codecs, used to be refused)", async ({ page }) => {
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await page.getByRole("button", { name: "Record a voice note" }).click();
  const pill = page.getByRole("group", { name: "Recording a voice message" });
  await expect(pill.getByRole("timer")).toHaveText("0:01", { timeout: 5_000 });
  await pill.getByRole("button", { name: "Done: keep the recording" }).click();
  await expect(page.locator(".hm-pending")).toContainText("Voice note · 0:01");
  await page.getByLabel("Note for Claude").fill("Recorded on Home");
  await page.getByRole("button", { name: "Leave the note", exact: true }).click();
  const note = page.locator(".hm-nt", { hasText: "Recorded on Home" });
  await expect(note.locator(".hm-heard")).toContainText("dog (bark)");
  await note.getByRole("button", { name: "More for this note" }).click();
  await page.getByRole("menuitem", { name: "Remove for good" }).click();

  // Leave it straight from recording.
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await expect(pill.getByRole("timer")).toHaveText("0:01", { timeout: 5_000 });
  await page.getByRole("button", { name: "Leave the note now" }).click();
  await expect(page.locator(".hm-nt.you .hm-heard").first()).toContainText("dog (bark)");
});

test("a recording that comes out empty says so instead of sending nothing", async ({ page, context }) => {
  // What an iPhone did when something else held the microphone: a microphone that sends only
  // silence, and a recorder that gives no data.
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
    const Real = window.MediaRecorder;
    window.MediaRecorder = class extends Real {
      constructor(s: MediaStream, o?: MediaRecorderOptions) {
        super(s, o);
        this.addEventListener("dataavailable", (e) => e.stopImmediatePropagation(), { capture: true });
      }
      set ondataavailable(_fn: ((e: BlobEvent) => void) | null) {}
    } as typeof MediaRecorder;
  });
  await signIn(page);
  await page.locator(".home-nav", { hasText: "Home" }).click();
  await page.getByRole("button", { name: "Record a voice note" }).click();
  const pill = page.getByRole("group", { name: "Recording a voice message" });
  await expect(pill.getByRole("timer")).toHaveText("0:01", { timeout: 5_000 });
  await pill.getByRole("button", { name: "Done: keep the recording" }).click();
  await expect(page.getByText("Nothing was recorded")).toBeVisible();
  await expect(page.locator(".hm-pending")).toHaveCount(0);
});

test("a recording the browser cuts short is sent whole, from the page's own copy of the sound", async ({ page, context }) => {
  // What iPhones did (WebKit bug 299164): the recorder's file stops early while the person talks on.
  // Here the recorder quietly stops taking sound after a second, while saying it still records.
  await context.addInitScript(() => {
    const Real = window.MediaRecorder;
    window.MediaRecorder = class extends Real {
      override start(slice?: number) {
        super.start(slice);
        setTimeout(() => super.pause(), 1000);
      }
      override get state(): RecordingState {
        const s = super.state;
        return s === "paused" ? "recording" : s;
      }
    } as typeof MediaRecorder;
  });
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByRole("button", { name: "Record a voice message" }).click();
  const pill = page.getByRole("group", { name: "Recording a voice message" });
  await expect(pill.getByRole("timer")).toHaveText("0:03", { timeout: 8_000 });
  await pill.getByRole("button", { name: "Done: keep the recording" }).click();
  const waiting = page.getByRole("list", { name: "Attached files" });
  await expect(waiting).toContainText("0:03");
  await page.getByPlaceholder("Describe what you want Claude to do").press("Enter");
  const player = page.locator(".msg-heard", { hasText: "Voice message" }).locator(".sent-audio.mine");
  await expect(player).toBeVisible();
  // The page's own copy went: a WAV, all three seconds of it.
  const src = await player.locator("audio").getAttribute("src");
  expect(src).toMatch(/\.wav$/);
  const body = await (await page.request.get(src!)).body();
  const seconds = body.readUInt32LE(40) / 2 / body.readUInt32LE(24);
  expect(seconds).toBeGreaterThan(2.5);
});

test("the microphone stopping by itself keeps the recording and says so", async ({ page, context }) => {
  await context.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await real(c);
      (window as unknown as { mic: MediaStream }).mic = stream;
      return stream;
    };
  });
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByRole("button", { name: "Record a voice message" }).click();
  const pill = page.getByRole("group", { name: "Recording a voice message" });
  await expect(pill.getByRole("timer")).toHaveText("0:02", { timeout: 6_000 });
  // A call comes in: the browser ends the microphone's track.
  await page.evaluate(() => (window as unknown as { mic: MediaStream }).mic.getAudioTracks()[0]!.dispatchEvent(new Event("ended")));
  await expect(pill).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Attached files" })).toContainText("Voice message");
  await expect(page.getByRole("status").filter({ hasText: "The microphone stopped by itself at 0:02" })).toBeVisible();
});
