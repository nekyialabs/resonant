import { test, expect } from "@playwright/test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { signIn } from "./helpers";

// Settings › Hearing › Voice server: paste the link a voice server's page gives, see how it's
// doing, test it, switch it off for a while and disconnect. A stand-in voice server answers here,
// the way voice/resonant_voice/api.py does.

const keys = new Set<string>();
const codes = new Set<string>();
let disconnects = 0;
const voice = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const key = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (req.url === "/v1/connect") {
      const { code, name } = JSON.parse(Buffer.concat(chunks).toString()) as { code: string; name: string };
      if (!codes.delete(code))
        return send(400, { error: { message: "this connect link is used up or too old; make a new one on the voice server's page", code: "bad_link" } });
      const secret = `rvk_${Math.random().toString(36).slice(2)}`;
      keys.add(secret);
      return send(200, { key: secret, name, server: "studio-pc" });
    }
    if (!keys.has(key)) return send(401, { error: { message: "a voice server key is needed", code: "invalid_api_key" } });
    if (req.url === "/v1/health")
      return send(200, { ok: true, paused: false, name: "studio-pc", jobs: ["words", "sounds", "tone"], card: { name: "RTX 5060 Ti" } });
    if (req.url === "/v1/disconnect") {
      disconnects++;
      keys.delete(key);
      return send(200, { ok: true });
    }
    if (req.url === "/v1/audio/listen") return send(200, { duration: 1, heard_on: "studio-pc", words: null, sounds: null, tone: null, errors: {} });
    send(404, { error: { message: "no such endpoint" } });
  });
});
let origin = "";
test.beforeAll(async () => {
  await new Promise<void>((r) => voice.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(voice.address() as AddressInfo).port}`;
});
test.afterAll(() => voice.close());

test("connect a voice server with its link, test it, switch it off, and disconnect", async ({ page }) => {
  await signIn(page);
  try {
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Hearing" }).first().click();
    // The two hearing rows moved here from General.
    await expect(page.getByText("Voice messages", { exact: true })).toBeVisible();
    await expect(page.getByText("Speech to text", { exact: true })).toBeVisible();

    const link = page.getByRole("textbox", { name: "Voice server connect link" });
    await link.fill(`${origin}/connect/NOT-A-CODE`);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByText(/said no: this connect link is used up/)).toBeVisible();

    codes.add("E2ECODE1234");
    await link.fill(`${origin}/connect/E2ECODE1234`);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Connected to studio-pc: words, sounds and tone. Not used yet." })).toBeVisible();
    await expect(page.getByText(`${origin} · knows this machine as`)).toBeVisible();

    await page.getByRole("button", { name: "Test", exact: true }).click();
    await expect(page.getByText(/^Heard a test sound on studio-pc's graphics card in \d+\.\d s\. It offers words, sounds and tone\.$/)).toBeVisible();

    // Who hears is chosen under Heard by: the voice server once it's connected, or this machine.
    const by = page.getByRole("button", { name: "Heard by" });
    await expect(by).toContainText("Voice server");
    const here = page.getByRole("option", { name: "This machine" });
    await expect(async () => {
      if (!(await here.isVisible())) await by.click();
      await here.click({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await expect(page.getByText("Connected to studio-pc. Voice notes are heard here; pick it under Heard by to use it.")).toBeVisible();
    await expect(by).toContainText("This machine");

    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(page.getByText("Disconnected from studio-pc. Voice messages are heard here.")).toBeVisible();
    await expect(link).toBeVisible();
    expect(disconnects).toBe(1);
  } finally {
    await page.request.delete("/api/voice-server");
  }
});
