import fs from "node:fs";
import { test, expect } from "@playwright/test";
import { composer, signIn } from "./helpers";

// Reading and sharing: diagrams and maths in a reply, file paths that open the file, a big paste
// kept as a file, prompt links that never send, and exporting the conversation.

test.describe.configure({ mode: "serial" });

test("a reply's diagram, maths and file paths; export as Markdown and a web page", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("Show me a rich reply");
  await box.press("Enter");
  const reply = page.locator(".a-msg").last();

  // The Mermaid block is drawn, and its source is a click away.
  await expect(reply.locator(".diagram svg")).toBeVisible();
  await expect(reply.locator(".diagram svg")).toContainText("Seed tray");
  await reply.getByRole("button", { name: "Show the diagram's source" }).click();
  await expect(reply.locator(".diagram-source")).toContainText("flowchart LR");
  await reply.getByRole("button", { name: "Show the diagram", exact: true }).click();

  // Maths is typeset; money is left as money.
  await expect(reply.locator(".katex").first()).toBeVisible();
  await expect(reply.locator(".katex-display")).toHaveCount(1);
  await expect(reply).toContainText("Prices like $5 or $10 stay as they are.");

  // A path in a code span is a chip that opens the Files tab at its line.
  const chip = reply.getByRole("button", { name: "beds.ts:12" });
  await expect(chip).toBeVisible();
  await chip.click();
  const viewer = page.locator(".viewer");
  await expect(viewer.locator(".viewer-path")).toContainText("src/beds.ts");
  await expect(viewer.locator(".code-line.hit")).toContainText("export const spacing = 45");
  // A Markdown link to a path does the same.
  await reply.getByRole("button", { name: "the schedule" }).click();
  await expect(viewer.locator(".code-line.hit .code-no")).toHaveText("30");

  // Export: the session details card offers Markdown and a web page.
  await page.getByRole("button", { name: "Session details" }).click();
  const [md] = await Promise.all([page.waitForEvent("download"), page.locator(".details").getByRole("button", { name: "Markdown" }).click()]);
  expect(md.suggestedFilename()).toBe("Show me a rich reply.md");
  const mdText = fs.readFileSync((await md.path())!, "utf8");
  expect(mdText).toContain("# Show me a rich reply");
  expect(mdText).toContain("### You");
  expect(mdText).toContain("```mermaid");
  expect(mdText).toContain("Prices like $5 or $10");

  await page.getByRole("button", { name: "Session details" }).click();
  const [html] = await Promise.all([page.waitForEvent("download"), page.locator(".details").getByRole("button", { name: "Web page" }).click()]);
  expect(html.suggestedFilename()).toBe("Show me a rich reply.html");
  const htmlText = fs.readFileSync((await html.path())!, "utf8");
  expect(htmlText).toContain("<title>Show me a rich reply</title>");
  expect(htmlText).toContain("<svg");
  expect(htmlText).toContain("<math");
  // Nothing in the page loads from anywhere else.
  expect(htmlText).not.toMatch(/<script|<link /);
  // It opens on its own and draws the diagram.
  await page.setContent(htmlText);
  await expect(page.locator(".diagram svg")).toContainText("Harvest");
});

test("a big paste becomes a file; Paste as text puts it back in the box", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.focus();
  const big = Array.from({ length: 900 }, (_, i) => `log line ${i + 1}: all quiet in the greenhouse`).join("\n");
  const paste = (text: string) =>
    box.evaluate((el, t) => {
      const data = new DataTransfer();
      data.setData("text/plain", t);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
  await paste(big);
  const chip = page.locator(".attachment.pasted");
  await expect(chip).toContainText("Pasted text");
  await expect(chip).toContainText("900 lines");
  await expect(box).toHaveValue("");
  await expect(page.locator(".composer-note")).toContainText("Big paste kept as pasted-text.txt");
  // A short paste still goes in the box as usual (the browser does it, so the event isn't stopped).
  await chip.getByRole("button", { name: "Paste as text" }).click();
  await expect(chip).toHaveCount(0);
  await expect(box).toHaveValue(big);
});

test("a prompt link opens New session with the prompt written in, and sends nothing", async ({ page }) => {
  await signIn(page);
  await expect(page.locator(".row").first()).toBeVisible();
  const rows = await page.locator(".row").count();
  await page.goto(`/new?prompt=${encodeURIComponent("Plan the herb spiral​")}`);
  await expect(page).toHaveURL(/\/#new$/);
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await expect(box).toHaveValue("Plan the herb spiral");
  const banner = page.locator(".linked-prompt");
  await expect(banner).toContainText("Prompt from a link");
  await expect(banner).toContainText("took out 1 hidden character");
  await page.waitForTimeout(500);
  await expect(page.locator(".row")).toHaveCount(rows);
  // A reload doesn't bring it back.
  await box.fill("");
  await page.reload();
  await expect(page.locator(".linked-prompt")).toHaveCount(0);

  // Your own message can be copied as a prompt link.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await box.fill("Name the paths");
  const mine = page.locator(".u-msg").filter({ hasText: "Name the paths" });
  // Right after the reload the page may not have reconnected yet, and New session doesn't
  // start without a connection (the text stays in the box), so press Enter until it goes.
  await expect(async () => {
    if (await box.isVisible()) await box.press("Enter");
    await expect(mine).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await mine.hover();
  await mine.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Copy as a prompt link" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const url = new URL(copied);
  expect(url.pathname).toBe("/new");
  expect(url.searchParams.get("prompt")).toBe("Name the paths");
  expect(url.searchParams.get("folder")).toContain("garden-app");
  await composer(page).fill("");
});
