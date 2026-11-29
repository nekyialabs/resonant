import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { signIn } from "./helpers";

// Parallel work in worktrees, on the seed shop repository from serve.mjs. The stand-in Claude
// Code names the branch "plant-labels", and a message about plant labels writes src/labels.ts
// (longer with Opus than with Sonnet), so two tries come out different.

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

async function newInShop(page: Page) {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.locator(".folder-pick-btn").click();
  await page.getByPlaceholder("Search folders, or paste a path").fill("seed-shop");
  await page.getByRole("option", { name: /^seed-shop/ }).click();
  await expect(page.getByRole("button", { name: "Where it works" })).toBeVisible();
}

async function pickWhere(page: Page, label: string) {
  await page.getByRole("button", { name: "Where it works" }).click();
  await page.getByRole("option", { name: new RegExp(`^${label}`) }).click();
}

test("New worktree: a session on its own branch, named by Claude, grouped under the repository", async ({ page }) => {
  await newInShop(page);
  await pickWhere(page, "New worktree");
  await expect(page.getByRole("textbox", { name: "Branch name" })).toBeVisible();
  await page.getByRole("combobox", { name: "First message" }).fill("Sketch the order of the seed packets");
  await page.getByRole("button", { name: "Start in a worktree" }).click();
  await expect(page.getByText("You said: Sketch the order of the seed packets")).toBeVisible();

  const wt = path.join(shopFolder(), ".claude", "worktrees", "plant-labels");
  expect(fs.existsSync(path.join(wt, "src", "basket.ts"))).toBe(true);
  // The row sits in seed-shop's folder and names the worktree instead of a branch.
  const nav = page.getByRole("navigation", { name: "Sessions" });
  await expect(nav.locator(".wt-tag[title=\"In a worktree: resonant/plant-labels\"]")).toBeVisible();

  // The chip is the worktree's branch; the card says where it came from.
  await page.getByRole("button", { name: /^Git: resonant\/plant-labels/ }).click();
  const card = page.getByRole("dialog", { name: "resonant/plant-labels" });
  await expect(card.getByText(/Worktree of seed-shop/)).toBeVisible();
  await expect(card.getByText("no changes yet")).toBeVisible();
  await expect(card.getByRole("button", { name: /Merge into/ })).toBeDisabled();
  await card.getByRole("button", { name: /All worktrees/ }).click();
  const list = page.getByRole("dialog", { name: "Worktrees of seed-shop" });
  await expect(list.getByText("plant-labels", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("Try 2 ways: two sessions from one message, side by side, then keep one", async ({ page }) => {
  await newInShop(page);
  await pickWhere(page, "Try 2 ways");
  const tries = page.getByRole("group", { name: "Each try" });
  await expect(tries.getByText("Try 1")).toBeVisible();
  // Opus for the first, Sonnet for the second.
  await tries.locator(".wt-try-pick").nth(0).getByRole("button", { name: /./ }).click();
  await page.locator(".picker-row", { hasText: "Opus 4.7" }).click();
  await page.keyboard.press("Escape");
  await tries.locator(".wt-try-pick").nth(1).getByRole("button", { name: /./ }).click();
  await page.locator(".picker-row", { hasText: "Sonnet 5.5" }).click();
  await page.keyboard.press("Escape");
  await expect(tries.locator(".wt-try-pick").nth(0)).toContainText("Opus 4.7");
  await expect(tries.locator(".wt-try-pick").nth(1)).toContainText("Sonnet 5.5");
  await page.getByRole("textbox", { name: "Branch name" }).fill("labels");
  await page.getByRole("combobox", { name: "First message" }).fill("Make plant labels for the pots");
  await page.getByRole("button", { name: "Start 2 tries" }).click();

  // The compare view opens on its own.
  await expect(page.getByRole("heading", { name: "2 tries" })).toBeVisible();
  const one = page.getByRole("article", { name: "Try 1" });
  const two = page.getByRole("article", { name: "Try 2" });
  await expect(one.getByText("resonant/labels-1")).toBeVisible();
  await expect(two.getByText("resonant/labels-2")).toBeVisible();
  await expect(one.locator(".wt-files").getByText("src/labels.ts", { exact: true })).toBeVisible();
  await expect(one.getByText(/each label has the plant's name/)).toBeVisible();
  await expect(two.getByText(/today's date after it/)).toBeVisible();
  await expect(one.locator(".wt-files").getByText("notes/labels.md", { exact: true })).toBeVisible();

  // Keep the second: the first try's worktree goes.
  await two.getByRole("button", { name: "Keep this one" }).click();
  await page.getByRole("dialog", { name: "Keep try 2?" }).getByRole("button", { name: "Keep try 2" }).click();
  await expect(page.getByText(/Kept try 2/)).toBeVisible();
  expect(fs.existsSync(path.join(shopFolder(), ".claude", "worktrees", "labels-1"))).toBe(false);
  expect(fs.existsSync(path.join(shopFolder(), ".claude", "worktrees", "labels-2", "src", "labels.ts"))).toBe(true);
});

test("the worktree list removes one, asking first when files would be lost", async ({ page }) => {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Make the basket typed and add a total").click();
  await page.getByRole("button", { name: /^Git: / }).click();
  await page.getByRole("button", { name: /worktrees? of this repository/ }).click();
  const list = page.getByRole("dialog", { name: "Worktrees of seed-shop" });
  const item = list.locator(".wt-item", { hasText: "labels-2" });
  await expect(item.getByText(/1 not committed/)).toBeVisible();
  await item.getByRole("button", { name: "Remove" }).click();
  await expect(item.getByText(/Removing labels-2 loses it/)).toBeVisible();
  await item.getByRole("button", { name: "Remove anyway" }).click();
  await expect(page.getByText(/Removed labels-2 and its branch resonant\/labels-2/)).toBeVisible();
  expect(fs.existsSync(path.join(shopFolder(), ".claude", "worktrees", "labels-2"))).toBe(false);

  // New session starts in the repository, not in the worktree used last (which is gone).
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page.getByRole("heading", { name: /What should we build in seed-shop/ })).toBeVisible();
});
