import { expect, type Page } from "@playwright/test";

export const PASSWORD = "e2e-password";

/** Sign in from the login page. */
export async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Sessions" })).toBeVisible();
}

/** The composer's text box (a combobox, for its "/" and "@" menus). */
export const composer = (page: Page) => page.getByRole("combobox", { name: "Message", exact: true });
