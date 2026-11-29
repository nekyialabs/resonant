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

/**
 * A saved session's row in the sidebar. A folder shows its newest few sessions and folds the
 * rest under "Show N more"; sessions other tests start push older ones there, so unfold first.
 */
export async function savedSession(page: Page, title: string) {
  const list = page.getByRole("navigation", { name: "Sessions" });
  const row = list.getByText(title).first();
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  await expect(row.or(more).first()).toBeVisible();
  if (!(await row.isVisible())) for (const b of await more.all()) await b.click();
  return row;
}
