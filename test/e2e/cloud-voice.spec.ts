import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// Settings › Hearing › Cloud: paste an OpenRouter key by hand, replace it, turn the cloud jobs on,
// and forget the key again. Nothing here reaches OpenRouter: the key is made up and never checked.

const KEY = "sk-or-v1-made-up-e2e-0000000000000000";
const NEW_KEY = "sk-or-v1-made-up-e2e-1111111111111111";

test("paste, replace and forget the OpenRouter key", async ({ page }) => {
  await signIn(page);
  const reset = () =>
    page.evaluate(() =>
      fetch("/api/cloud-voice", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "", apiOnly: false, capUsd: null }),
      }),
    );
  try {
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Hearing" }).first().click();
    await expect(page.getByRole("heading", { name: "Cloud", exact: true })).toBeVisible();

    // No key yet: the cloud switches wait for one.
    const apiOnly = page.getByRole("switch", { name: "API only" });
    await expect(apiOnly).toBeDisabled();
    await expect(page.getByText("From openrouter.ai: Settings, then API Keys. It stays on this machine.")).toBeVisible();

    const box = page.getByLabel("OpenRouter key");
    await box.fill(KEY);
    await box.press("Enter");
    await expect(page.getByText(/^Saved on .+\. Paste a new one to replace it\.$/)).toBeVisible();
    await expect(box).toHaveValue("");
    await expect(box).toHaveAttribute("placeholder", /saved/);

    // The key stays on the machine: the page never gets it back.
    const info = await page.evaluate(() => fetch("/api/cloud-voice").then((r) => r.text()));
    expect(info).not.toContain("sk-or-");
    await expect(page.locator("body")).not.toContainText("sk-or-v1");

    // API only turns on all three jobs, Speaking included.
    await expect(apiOnly).toBeEnabled();
    await apiOnly.locator("..").click();
    await expect(apiOnly).toBeChecked();
    await expect(page.getByRole("switch", { name: "Write down voice notes in the cloud" })).toBeChecked();
    await expect(page.getByRole("switch", { name: "Listen to voice notes in the cloud" })).toBeChecked();
    await expect(page.getByLabel("Speech model")).toBeVisible();

    // Replace it by pasting a new one over the old.
    await box.fill(NEW_KEY);
    await box.blur();
    await expect(box).toHaveValue("");
    expect(await page.evaluate(() => fetch("/api/cloud-voice").then((r) => r.text()))).not.toContain("sk-or-");

    // Forget: no key, and the cloud is off again.
    await page.getByRole("button", { name: "Forget", exact: true }).click();
    await expect(page.getByText("From openrouter.ai: Settings, then API Keys. It stays on this machine.")).toBeVisible();
    await expect(apiOnly).not.toBeChecked();
    await expect(apiOnly).toBeDisabled();
  } finally {
    await reset();
  }
});
