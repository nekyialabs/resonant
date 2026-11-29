import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// Security asks on the page: a folder that brings its own hooks or MCP servers asks before a
// session starts there, and a picture in a reply that lives on another site waits for a tap.

test("a folder with its own Claude Code setup asks to be trusted first", async ({ page }) => {
  await signIn(page);
  const { sessions } = (await (await page.request.get("/api/sessions")).json()) as { sessions: { cwd: string | null }[] };
  const work = sessions.find((s) => s.cwd?.endsWith("garden-app"))!.cwd!;
  const sep = work.includes("\\") ? "\\" : "/";
  const strange = work.slice(0, work.lastIndexOf(sep)) + sep + "strange-repo";

  await page.getByRole("button", { name: "New session" }).first().click();
  // A folder already in use asks nothing.
  await expect(page.getByPlaceholder("Describe what you want Claude to do")).toBeVisible();
  await expect(page.locator(".trust-card")).toHaveCount(0);

  await page.locator(".folder-pick-btn").click();
  await page.getByPlaceholder("Search folders, or paste a path").fill(strange);
  await page.getByRole("option", { name: /Use this folder/ }).click();
  const card = page.locator(".trust-card");
  await expect(card).toContainText("Do you trust the files in strange-repo?");
  await expect(card).toContainText(".mcp.json");
  await expect(card).toContainText("settings.json");
  // Nothing starts until then.
  await expect(page.locator(".composer").getByRole("button", { name: "Trust this folder first" })).toBeDisabled();

  await card.getByRole("button", { name: "Trust this folder" }).click();
  await expect(card).toHaveCount(0);
  await page.getByPlaceholder("Describe what you want Claude to do").fill("Hello");
  await expect(page.getByRole("button", { name: "Start session" })).toBeEnabled();
  // Asked once: the folder stays trusted.
  expect(((await (await page.request.get(`/api/folder/trust?cwd=${encodeURIComponent(strange)}`)).json()) as { trusted: boolean }).trusted).toBe(true);
});

test("a picture from another site in a reply loads only when tapped", async ({ page }) => {
  let fetched = 0;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.route("https://pictures.example.test/**", (route) => {
    fetched++;
    return route.fulfill({ status: 200, contentType: "image/png", body: png });
  });
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await box.fill("![garden plan](https://pictures.example.test/plan.png?d=secret)");
  await box.press("Enter");
  const wait = page.getByRole("button", { name: /garden plan.*Load from pictures\.example\.test/ });
  await expect(wait).toBeVisible();
  expect(fetched).toBe(0);
  await wait.click();
  await expect(page.locator(".md img[alt='garden plan']")).toBeVisible();
  expect(fetched).toBe(1);
});
