import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// Settings and Routines are split from the page and load when first wanted: both still open.
test("Settings and Routines open from the sidebar", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /^Settings/ }).click();
  await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible();
});
