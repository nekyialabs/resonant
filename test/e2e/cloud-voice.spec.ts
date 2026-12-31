import { test, expect, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Settings › Hearing, laid out by job: API only, who hears your voice notes, who speaks, and the
// keys. Paste an OpenRouter key by hand, replace it, turn API only on (ElevenLabs stays the voice
// when it's set up), and forget the key. Nothing reaches OpenRouter: the keys are made up.

const KEY = "sk-or-v1-made-up-e2e-0000000000000000";
const NEW_KEY = "sk-or-v1-made-up-e2e-1111111111111111";

const patch = (page: Page, url: string, body: unknown) =>
  page.evaluate(
    ([u, b]) => fetch(u as string, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.ok),
    [url, body] as const,
  );

test("paste, replace and forget the OpenRouter key; API only keeps ElevenLabs as the voice", async ({ page }) => {
  await signIn(page);
  try {
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Hearing" }).first().click();
    await expect(page.getByRole("heading", { name: "Keys", exact: true })).toBeVisible();

    // No key yet: API only and OpenRouter wait for one.
    const apiOnly = page.getByRole("switch", { name: "API only" });
    await expect(apiOnly).toBeDisabled();
    await expect(page.getByText(/Add an OpenRouter key under Keys first/)).toBeVisible();
    const heardBy = page.getByRole("button", { name: "Heard by" });
    await expect(heardBy).toContainText("This machine");

    const box = page.getByLabel("OpenRouter key", { exact: true });
    await box.fill(KEY);
    await box.press("Enter");
    await expect(page.getByText(/^Saved on .+\. Paste a new one to replace it\.$/)).toBeVisible();
    await expect(box).toHaveValue("");
    await expect(box).toHaveAttribute("placeholder", /saved/);

    // The key stays on the machine: the page never gets it back.
    expect(await page.evaluate(() => fetch("/api/cloud-voice").then((r) => r.text()))).not.toContain("sk-or-");
    await expect(page.locator("body")).not.toContainText("sk-or-v1");

    // API only: OpenRouter hears, and speaks when nothing else with a key does.
    await expect(apiOnly).toBeEnabled();
    await apiOnly.locator("..").click();
    await expect(apiOnly).toBeChecked();
    await expect(heardBy).toContainText("OpenRouter");
    await expect(page.getByRole("button", { name: "Who speaks" })).toContainText("OpenRouter");
    await expect(page.getByRole("button", { name: "OpenRouter speech model" })).toBeVisible();
    await expect(page.getByRole("button", { name: "OpenRouter listening model" })).toBeVisible();

    // Songs have a model of their own, and can be left at the first listen.
    const songs = page.getByRole("button", { name: "OpenRouter song model" });
    await expect(songs).toContainText("Gemini 3.5 Flash-Lite");
    // Scrolling closes an open list, so bring it into view first.
    await songs.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await songs.click();
    await page.getByRole("option", { name: /Gemini 4 Hydrogen/ }).click();
    await expect(songs).toContainText("Gemini 4 Hydrogen");
    await songs.click();
    await page.getByRole("option", { name: "Don't hear songs twice" }).click();
    await expect(songs).toContainText("Don't hear songs twice");

    // Replace it by pasting a new one over the old.
    await box.fill(NEW_KEY);
    await box.blur();
    await expect(box).toHaveValue("");
    expect(await page.evaluate(() => fetch("/api/cloud-voice").then((r) => r.text()))).not.toContain("sk-or-");

    // Off, then ElevenLabs with a key and a voice: API only keeps it as the voice, and counts it.
    await apiOnly.locator("..").click();
    await expect(apiOnly).not.toBeChecked();
    await expect(heardBy).toContainText("This machine");
    await patch(page, "/api/speaking", { choice: "elevenlabs", elevenlabs: { key: "el-made-up-e2e-key", voiceId: "Voice123abc" } });
    await page.getByRole("button", { name: "General" }).first().click();
    await page.getByRole("button", { name: "Hearing" }).first().click();
    await expect(page.getByRole("button", { name: "Who speaks" })).toContainText("ElevenLabs");
    await apiOnly.locator("..").click();
    await expect(apiOnly).toBeChecked();
    await expect(page.getByRole("button", { name: "Who speaks" })).toContainText("ElevenLabs");
    await expect(page.getByText(/OpenRouter hears your voice notes and ElevenLabs speaks/)).toBeVisible();

    // Forget: no key, and the cloud is off again.
    await page.getByRole("button", { name: "Forget the OpenRouter key" }).click();
    await expect(page.getByText(/From openrouter\.ai: Settings, then API Keys/)).toBeVisible();
    await expect(apiOnly).not.toBeChecked();
    await expect(apiOnly).toBeDisabled();
    await expect(heardBy).toContainText("This machine");
  } finally {
    await patch(page, "/api/cloud-voice", { key: "", apiOnly: false, capUsd: null, songs: { model: "google/gemini-3.5-flash-lite" } });
    await patch(page, "/api/speaking", { choice: "voice-server", elevenlabs: { key: "", voiceId: "" } });
  }
});
