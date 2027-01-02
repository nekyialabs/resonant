import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// Settings › Devices connects the iPhone app, which isn't ready for everyone yet: the menu shows
// it only where the server says the app is in use (devicesListed in server/devices.ts).

test("Devices stays out of Settings until the iPhone app is in use", async ({ page }) => {
  await signIn(page);
  const asked = page.waitForResponse("**/api/devices");
  await page.keyboard.press("Control+,");
  const menu = page.getByRole("navigation", { name: "Settings" });
  await expect(menu.getByRole("button", { name: "Machines" })).toBeVisible();
  await asked;
  await expect(menu.getByRole("button", { name: "Devices", exact: true })).toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.route("**/api/devices", (route) => route.fulfill({ json: { devices: [], listed: true } }));
  await page.keyboard.press("Control+,");
  await menu.getByRole("button", { name: "Devices", exact: true }).click();
  await expect(page.getByRole("button", { name: "Add iPhone app" })).toBeVisible();
});
