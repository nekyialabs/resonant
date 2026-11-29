import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { signIn } from "./helpers";

// Git from the page, on the seed shop repository from serve.mjs: a feature branch, pushed,
// with three files not committed. The stand-in Claude Code drafts the commit message and the
// pull request, and the stand-in gh opens it (number 57, two checks running).

test.describe.configure({ mode: "serial" });

const shopFolder = () => {
  const dir = fs
    .readdirSync(os.tmpdir())
    .filter((d) => d.startsWith("resonant-e2e-"))
    .map((d) => path.join(os.tmpdir(), d))
    .filter((d) => fs.existsSync(path.join(d, "shop-folder.txt")))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  return fs.readFileSync(path.join(dir, "shop-folder.txt"), "utf8");
};

async function open(page: Page) {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Make the basket typed and add a total").click();
  await expect(page.getByText("Checkout now says")).toBeVisible();
}

test("the branch chip shows what waits, and the card offers the next step", async ({ page }) => {
  await open(page);
  const chip = page.getByRole("button", { name: /^Git: checkout-page, 3 not committed/ });
  await expect(chip).toBeVisible();
  await chip.click();
  const card = page.getByRole("dialog", { name: "checkout-page" });
  await expect(card.getByText("From main · up to date with origin/checkout-page")).toBeVisible();
  await expect(card.getByText("3 files not committed")).toBeVisible();
  await expect(card.getByText("1 commit not on main")).toBeVisible();
  await expect(card.getByRole("button", { name: "Commit, push and open PR" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
});

test("the Diff tab compares against the last commit or the branch, and reverts one part", async ({ page }) => {
  await open(page);
  // The side panel may already be open on a wide screen.
  const openPanel = page.getByRole("button", { name: "Open side panel" }).first();
  if (await openPanel.isVisible()) await openPanel.click();
  const compare = page.getByRole("radiogroup", { name: "Compare" });
  await compare.getByRole("radio", { name: "Uncommitted" }).click();
  await expect(page.getByText("since the last commit")).toBeVisible();
  await expect(page.getByRole("group", { name: "Changes to notes/stock.md" })).toBeVisible();
  await compare.getByRole("radio", { name: "Branch" }).click();
  await expect(page.getByText("against main")).toBeVisible();
  await expect(page.getByRole("group", { name: "Changes to src/checkout.ts" })).toBeVisible();

  await compare.getByRole("radio", { name: "Uncommitted" }).click();
  const basket = page.getByRole("group", { name: "Changes to src/basket.ts" });
  await basket.getByRole("button", { name: /^Revert this part/ }).click();
  await expect(page.getByText(/Reverted lines 1–5 of src\/basket.ts/)).toBeVisible();
  const file = path.join(shopFolder(), "src", "basket.ts");
  await expect.poll(() => fs.readFileSync(file, "utf8")).toBe("export const basket = [];\n");
  // Undo puts the session's version back.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => fs.readFileSync(file, "utf8")).toContain("export function total");
});

test("commit with Claude's message, push, and open a pull request with its checks", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /^Git: checkout-page/ }).click();
  await page.getByRole("button", { name: "Commit, push and open PR" }).click();
  const dlg = page.getByRole("dialog", { name: "Commit changes" });
  await expect(dlg.getByText("Drafted by Claude")).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByLabel("Message")).toHaveValue(/^Type the basket and add a running total/);
  // Leave the notes out of this commit.
  await dlg.getByRole("checkbox", { name: "notes/stock.md" }).uncheck();
  await expect(dlg.getByText("2 of 3")).toBeVisible();
  await dlg.getByRole("button", { name: "Commit, push and open PR" }).click();

  const pr = page.getByRole("dialog", { name: "Open a pull request" });
  await expect(pr.getByText("Drafted by Claude")).toBeVisible({ timeout: 20_000 });
  await expect(pr.getByLabel("Title")).toHaveValue("Add the seed shop checkout page");
  await pr.getByRole("checkbox", { name: "Open as a draft" }).check();
  await pr.getByRole("button", { name: "Open pull request" }).click();
  await expect(page.getByText("Opened pull request #57")).toBeVisible();

  const prChip = page.getByRole("button", { name: /^Pull request #57, draft, 2 running/ });
  await expect(prChip).toBeVisible();
  await expect(page.getByRole("button", { name: /^Git: checkout-page, 1 not committed/ })).toBeVisible();
  await prChip.click();
  const card = page.getByRole("dialog", { name: "checkout-page" });
  await expect(card.getByText("Add the seed shop checkout page")).toBeVisible();
  await card.getByRole("button", { name: /2 running/ }).click();
  await expect(card.getByRole("link", { name: "check (Windows)" })).toBeVisible();

  const shop = shopFolder();
  const { execFileSync } = await import("node:child_process");
  const log = execFileSync("git", ["log", "-1", "--format=%s", "--name-only"], { cwd: shop, encoding: "utf8" });
  expect(log).toContain("Type the basket and add a running total");
  expect(log).toContain("src/basket.ts");
  expect(log).not.toContain("notes/stock.md");
});
