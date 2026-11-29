import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { PASSWORD } from "./helpers";

// After a password sign-in at an address with no passkey yet, Resonant offers to make one.
// Passkeys need https or localhost, so these run at localhost rather than 127.0.0.1, with
// Chromium's software authenticator standing in for Face ID or Windows Hello.

test.describe.configure({ mode: "serial" });

const port = Number(process.env.E2E_PORT || 3299);
const home = `http://localhost:${port}/`;
const sessions = (page: Page) => page.getByRole("navigation", { name: "Sessions" });

async function withPassword(page: Page) {
  await page.goto(home);
  await page.getByPlaceholder("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function addAuthenticator(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

test("the offer shows after the password, and Not now goes in", async ({ page }) => {
  await withPassword(page);
  await expect(page.getByRole("heading", { name: "Skip the password next time?" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(sessions(page)).toBeVisible();
});

test("Don't ask again keeps it away on this device", async ({ page, context }) => {
  await withPassword(page);
  await page.getByRole("button", { name: "Don't ask again on this device" }).click();
  await expect(sessions(page)).toBeVisible();
  await context.clearCookies();
  await withPassword(page);
  await expect(sessions(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Skip the password next time?" })).toHaveCount(0);
});

test("making a passkey goes in, and it signs in next time", async ({ page, context }) => {
  await addAuthenticator(context, page);
  await withPassword(page);
  await page.getByRole("button", { name: "Make a passkey" }).click();
  await expect(sessions(page)).toBeVisible();
  await context.clearCookies();
  // The passkey is offered in the password field's suggestions; the stand-in authenticator
  // says yes on its own, so the page goes straight in.
  await page.goto(home);
  await expect(sessions(page)).toBeVisible();
});
