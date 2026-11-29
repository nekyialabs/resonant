import { test, expect, type Page } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Answering Claude: its multiple-choice questions on a card, "Allow always" with a place to
// keep the rule, and "Deny and say why". The stand-in Claude Code asks a question when the
// prompt says "question" (two with "two questions"), and asks to run a command, offering an
// always-rule, when it says "permission"; its replies say what reached it.

test.describe.configure({ mode: "serial" });

async function open(page: Page) {
  await signIn(page);
  await page.getByRole("navigation", { name: "Sessions" }).getByText("Plan the tomato beds").click();
  await expect(page.getByText("Three beds, south facing.")).toBeVisible();
}

test("Claude's question shows its choices, and the answer goes back to Claude", async ({ page }) => {
  await open(page);
  await composer(page).fill("I have a question for you");
  await composer(page).press("Enter");
  const card = page.getByRole("form", { name: "Claude asks" });
  await expect(card.getByText("Which beds should get the tomatoes?")).toBeVisible();
  await expect(card.getByText("More sun in the afternoon")).toBeVisible();
  // No plain Allow for a question: it would send no answer.
  await expect(page.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
  const send = card.getByRole("button", { name: "Send answer" });
  await expect(send).toBeDisabled();
  await card.getByRole("radio", { name: /Raised bed/ }).click();
  await expect(card.getByRole("radio", { name: /Raised bed/ })).toHaveAttribute("aria-checked", "true");
  await send.click();
  await expect(page.getByText("You answered: Raised bed")).toBeVisible();
  await expect(card).toHaveCount(0);
});

test("two questions: number keys pick, several choices, and a typed answer of your own", async ({ page }) => {
  await open(page);
  await composer(page).fill("two questions, please");
  await composer(page).press("Enter");
  const card = page.getByRole("form", { name: "Claude asks" });
  await expect(card.getByText("1 of 2")).toBeVisible();
  // Out of the message box, 1 picks the first choice and moves on by itself.
  await card.getByText("Which beds should get the tomatoes?").click();
  await page.keyboard.press("1");
  await expect(card.getByText("What should go in with them?")).toBeVisible();
  await card.getByRole("checkbox", { name: /Basil/ }).click();
  await card.getByRole("checkbox", { name: /Chives/ }).click();
  await card.getByRole("textbox", { name: "Your own answer" }).fill("Nasturtiums");
  // Back keeps what was chosen.
  await card.getByRole("button", { name: "Back" }).click();
  await expect(card.getByRole("radio", { name: /North bed/ })).toHaveAttribute("aria-checked", "true");
  await card.getByRole("button", { name: "Next" }).click();
  await card.getByRole("button", { name: "Send answers" }).click();
  await expect(page.getByText("You answered: North bed / Basil, Chives, Nasturtiums")).toBeVisible();
});

test("Skip lets Claude carry on without an answer", async ({ page }) => {
  await open(page);
  await composer(page).fill("one more question");
  await composer(page).press("Enter");
  await page.getByRole("form", { name: "Claude asks" }).getByRole("button", { name: "Skip" }).click();
  await expect(page.getByText("No answer, so I'll carry on.")).toBeVisible();
});

test("Allow always says what it covers, and keeps it where you choose", async ({ page }) => {
  await open(page);
  await composer(page).fill("permission, and always?");
  await composer(page).press("Enter");
  const banner = page.getByRole("group", { name: "Approval" });
  await expect(banner.getByText("Always covers")).toBeVisible();
  await expect(banner.locator(".covers code")).toHaveText("echo hello");
  await banner.getByRole("button", { name: "Where Allow always applies" }).click();
  await page.getByRole("option", { name: /for this session/ }).click();
  await banner.getByRole("button", { name: "Allow always", exact: true }).click();
  await expect(page.getByText("Ran it, and I won't ask again (kept in session).")).toBeVisible();
});

test("Deny and say why tells Claude what to do instead", async ({ page }) => {
  await open(page);
  await composer(page).fill("permission, then no thanks");
  await composer(page).press("Enter");
  const banner = page.getByRole("group", { name: "Approval" });
  await banner.getByRole("button", { name: "Deny and say why" }).click();
  await banner.getByRole("textbox", { name: "What Claude should do instead" }).fill("Water by hand instead");
  await banner.getByRole("button", { name: "Deny and send" }).click();
  await expect(page.getByText("Not running it. You said: Water by hand instead")).toBeVisible();
});

test("a subagent's approval says which subagent asked", async ({ page }) => {
  await open(page);
  await composer(page).fill("subagent permission");
  await composer(page).press("Enter");
  const banner = page.getByRole("group", { name: "Approval" });
  await expect(banner.getByText("Explore subagent · Check the soil")).toBeVisible();
  await banner.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByText("The Explore subagent ran it.")).toBeVisible();
});
