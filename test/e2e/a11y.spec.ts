import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { composer, signIn } from "./helpers";

// Accessibility: every main screen, scanned with axe-core in dark and light, on a desktop and
// a phone (this file runs in both projects). Any issue fails the test with where it is and why.
// Then the keyboard: F6 between areas, the arrow keys and Shift+F10 in the sidebar, and a reply
// that is announced once rather than word by word.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

type Found = { screen: string; rule: string; impact: string; help: string; where: string[] };

async function scan(page: Page, screen: string, found: Found[]) {
  // Let entrances (fades, slides) finish, so colours are read at full strength.
  await page.waitForTimeout(350);
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  for (const v of r.violations) {
    const nodes = v.nodes.filter((n) => {
      // The message box is a multi-line combobox (its "/" and "@" menus). ARIA 1.2 lists the
      // role for <input> only, but screen readers handle it on a <textarea>, and a one-line
      // <input> would be worse for writing messages. Deliberate; the only exception.
      if (v.id === "aria-allowed-role" && n.html.startsWith("<textarea") && n.html.includes('role="combobox"')) return false;
      return true;
    });
    if (nodes.length)
      found.push({ screen, rule: v.id, impact: v.impact ?? "", help: v.help, where: nodes.slice(0, 5).map((n) => `${n.target.join(" ")}: ${(n.failureSummary ?? "").replace(/\s+/g, " ").slice(0, 220)}`) });
  }
}

const report = (found: Found[]) => found.map((f) => `\n[${f.screen}] ${f.rule} (${f.impact}): ${f.help}\n  - ${f.where.join("\n  - ")}`).join("");

async function openSessions(page: Page) {
  if (test.info().project.name === "phone") await page.getByRole("button", { name: "Sessions" }).first().click();
  const list = page.getByRole("navigation", { name: "Sessions" });
  const more = list.getByRole("button", { name: /^Show \d+ more$/ });
  while (await more.count()) await more.first().click();
  return list;
}

async function runFromPalette(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
}

for (const theme of ["dark", "light"] as const) {
  test(`no accessibility issues on the main screens, ${theme}`, async ({ page }) => {
    test.setTimeout(120_000);
    const phone = test.info().project.name === "phone";
    await page.addInitScript((t) => localStorage.setItem("clod-theme", t), theme);
    const found: Found[] = [];

    await page.goto("/");
    await expect(page.getByPlaceholder("Password")).toBeVisible();
    await scan(page, "sign in", found);
    await signIn(page);
    await scan(page, "start", found);

    // A saved session, then a new one of this run's own (other test files share the server and
    // look for their own lines) with a request for approval, and the reply after Deny.
    const list = await openSessions(page);
    if (phone) await scan(page, "sessions drawer", found);
    await list.getByText("Plan the tomato beds").first().click();
    await expect(page.getByText("Three beds, south facing.")).toBeVisible();
    await scan(page, "saved session", found);
    await page.keyboard.press("Control+Shift+O");
    const box = page.getByPlaceholder("Describe what you want Claude to do");
    await expect(box).toBeVisible();
    await box.fill(`permission for the accessibility check, ${test.info().project.name} ${theme}?`);
    if (phone) await page.getByRole("button", { name: /^(send|start)/i }).first().click();
    else await box.press("Enter");
    await expect(page.getByRole("button", { name: "Allow", exact: true }).first()).toBeVisible();
    await scan(page, "approval", found);
    await page.getByRole("button", { name: "Deny", exact: true }).first().click();
    await expect(page.getByText("Okay, I didn't run it.")).toBeVisible();
    await scan(page, "session", found);

    // Find in this conversation, with a match marked.
    await page.keyboard.press("Control+f");
    await page.getByRole("searchbox", { name: "Find in this conversation" }).fill("didn't");
    await expect(page.locator(".find-count")).toHaveText(/ of /);
    await scan(page, "find in conversation", found);
    await page.keyboard.press("Escape");

    // Every tab of the side panel.
    if (!phone) {
      const tabs = page.getByRole("toolbar", { name: "Side panel tabs" });
      if (!(await tabs.count())) await page.keyboard.press("Control+Alt+b");
      await expect(tabs).toBeVisible();
      const tab = tabs.locator("button.rp-tab");
      const n = await tab.count();
      for (let i = 0; i < n; i++) {
        await tab.nth(i).click();
        await scan(page, `side panel: ${(await tab.nth(i).textContent())?.trim()}`, found);
      }
    }

    // The sidebar row's actions: a menu on a desktop, a sheet on a phone.
    if (phone) {
      await page.getByRole("button", { name: "Sessions" }).first().click();
      await page.getByRole("button", { name: /^Actions for / }).first().click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await scan(page, "row actions sheet", found);
      await page.getByRole("button", { name: "Cancel" }).click();
      // Back to the conversation, so the drawer is out of the way.
      await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").first().click();
    } else {
      await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").first().click({ button: "right" });
      await expect(page.getByRole("menu")).toBeVisible();
      await scan(page, "row menu", found);
      await page.keyboard.press("Escape");
    }

    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await scan(page, "command palette", found);
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+/");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    await scan(page, "keyboard shortcuts", found);
    await page.keyboard.press("Escape");

    await runFromPalette(page, "Home");
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeAttached();
    await scan(page, "home", found);
    await runFromPalette(page, "Command: what needs");
    await scan(page, "command", found);
    await runFromPalette(page, "Routines, timers");
    await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
    await scan(page, "routines", found);
    await runFromPalette(page, "Usage across");
    await expect(page.getByRole("heading", { name: "Usage", level: 1 })).toBeVisible();
    await scan(page, "usage", found);

    await page.keyboard.press("Control+Shift+O");
    await expect(page.getByPlaceholder("Describe what you want Claude to do")).toBeVisible();
    await scan(page, "new session", found);

    // Every section of Settings: a side list on a desktop; on a phone, a list that each opens over.
    await page.keyboard.press("Control+,");
    const item = page.locator(phone ? ".st-list-row:not(.st-list-signout)" : ".st-nav-item:not(.st-signout)");
    await expect(item.first()).toBeVisible();
    if (phone) await scan(page, "settings list", found);
    const count = await item.count();
    for (let i = 0; i < count; i++) {
      const name = (await item.nth(i).textContent())?.trim();
      await item.nth(i).click();
      await scan(page, `settings: ${name}`, found);
      if (phone) {
        await page.getByRole("button", { name: "Back to Settings" }).click();
        await expect(item.first()).toBeVisible();
      }
    }

    expect(found, report(found)).toEqual([]);
  });
}

test("the keyboard moves between areas, through the sidebar, and opens a row's actions", async ({ page }) => {
  test.skip(test.info().project.name === "phone", "keyboard areas are a desktop thing");
  await signIn(page);
  const list = await openSessions(page);
  await list.getByText("Plan the tomato beds").first().click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();

  // F6 goes from the sidebar to the conversation's message box, and back to the same row.
  const row = list.getByRole("button", { name: /Plan the tomato beds/ }).first();
  await row.focus();
  await page.keyboard.press("F6");
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press("Shift+F6");
  await expect(row).toBeFocused();

  // The arrow keys move through the rows; Shift+F10 opens the focused row's actions.
  await page.keyboard.press("ArrowDown");
  await expect(row).not.toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(row).toBeFocused();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem").last()).toBeFocused();
  // Escape closes it, and focus goes back to the row.
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();

  // Rename from the menu: the rename box takes focus.
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await expect(page.locator("input:focus")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a streamed reply is announced once, not word by word", async ({ page }) => {
  test.skip(test.info().project.name === "phone", "the same on a phone");
  await signIn(page);
  const list = await openSessions(page);
  await list.getByText("Plan the tomato beds").first().click();
  // The conversation itself is not a live region (a screen reader would read every word as it
  // streams); one polite line says when the reply is done.
  const log = page.locator(".scroll").first();
  await expect(log).toBeVisible();
  expect(await log.evaluate((el) => Boolean(el.closest("[aria-live]")) || Boolean(el.querySelector("[aria-live]:not(.sr-only)")))).toBe(false);
  await composer(page).fill("Say something");
  await composer(page).press("Enter");
  await expect(page.getByText("You said: Say something").last()).toBeVisible();
  const live = page.locator("main .sr-only[aria-live]");
  await expect(live).toHaveText(/replied$/);
});
