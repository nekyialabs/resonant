import { test, expect } from "@playwright/test";
import { composer, PASSWORD } from "./helpers";

// On a phone, the session list is a drawer behind the Sessions button, and a session fills
// the screen.

test("on a phone, the drawer opens a session, which sends, and the drawer comes back", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  await page.getByRole("button", { name: "Sessions" }).first().click();
  await expect(list.getByText("Plan the tomato beds")).toBeInViewport();
  await list.getByText("Plan the tomato beds").click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
  await composer(page).fill("Hello from a phone");
  await page.getByRole("button", { name: /^send/i }).first().click();
  await expect(page.getByText("You said: Hello from a phone")).toBeVisible();
  // Nothing on the page is wider than the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Sessions", exact: true }).first().click();
  await expect(list.getByText("Plan the tomato beds")).toBeInViewport();
});
