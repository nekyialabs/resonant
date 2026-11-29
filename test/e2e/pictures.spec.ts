import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// Pictures of any size: one too big for Claude is made smaller in the browser (WebP at up to
// 2576 px), says so while it's being made ready, and Send waits for it rather than losing it.

/** A big PNG made here: a soft gradient with fine stripes, like a large screenshot. Stored, not squeezed, so it's well over 5 MB. */
function bigPng(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3;
      const stripe = (x >> 3) % 2 === 0 ? 18 : 0;
      raw[i] = (x * 255) / width;
      raw[i + 1] = (y * 255) / height - stripe;
      raw[i + 2] = 160 + stripe;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** What the page sends: each message ("start" or "send") over the socket, with its pictures' kinds and sizes. */
function watchSends(page: Page) {
  const sent: Array<{ text: string; pictures: Array<{ mediaType: string; bytes: number; name: string }> }> = [];
  page.on("websocket", (ws) =>
    ws.on("framesent", (f) => {
      if (typeof f.payload !== "string" || !/"type":"(send|start)"/.test(f.payload)) return;
      const msg = JSON.parse(f.payload) as { text: string; attachments?: Array<{ kind: string; mediaType: string; data: string; name: string }> };
      sent.push({
        text: msg.text,
        pictures: (msg.attachments ?? []).filter((a) => a.kind === "image").map((a) => ({ mediaType: a.mediaType, bytes: Math.floor((a.data.length * 3) / 4), name: a.name })),
      });
    }),
  );
  return sent;
}

test("a picture over 5 MB is made smaller here, and Send waits for it", async ({ page }) => {
  const png = bigPng(3600, 2400);
  expect(png.length).toBeGreaterThan(20 * 1024 * 1024);
  const sent = watchSends(page);
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await page.locator(".bar input[type=file]").setInputFiles({ name: "big-screenshot.png", mimeType: "image/png", buffer: png });
  // It shows at once, saying it's being made ready, with its size as picked.
  const busy = page.locator(".attachment.image.busy");
  await expect(busy).toContainText("big-screenshot.png");
  await expect(busy).toContainText(/Getting it ready… \d+ MB/);
  // Send straight away: it goes once the picture is ready.
  await box.fill("Too big?");
  await box.press("Enter");
  const msg = page.locator(".u-msg", { hasText: "Too big?" }).last();
  await expect(msg.locator(".pics img")).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator(".attachment")).toHaveCount(0);

  expect(sent).toHaveLength(1);
  const [pic] = sent[0]!.pictures;
  expect(pic!.mediaType).toBe("image/webp");
  expect(pic!.name).toBe("big-screenshot.webp");
  expect(pic!.bytes).toBeLessThan(5 * 1024 * 1024);
  // Drawn at Claude's own 2576 px on the long side, not the 3600 picked.
  const size = await msg.locator(".pics img").evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  });
  expect(size).toEqual([2576, 1717]);
});

test("a small picture Claude reads goes as it is", async ({ page }) => {
  const sent = watchSends(page);
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  const box = page.getByPlaceholder("Describe what you want Claude to do");
  await page.locator(".bar input[type=file]").setInputFiles(fileURLToPath(new URL("./fixtures/garden.jpg", import.meta.url)));
  await expect(page.locator(".attachment.image img")).toHaveCount(1);
  await expect(page.locator(".attachment.image")).toHaveAttribute("title", "garden.jpg");
  await box.fill("As it is?");
  await box.press("Enter");
  await expect(page.locator(".u-msg", { hasText: "As it is?" }).locator(".pics img")).toHaveCount(1);
  expect(sent[0]!.pictures).toEqual([{ mediaType: "image/jpeg", bytes: expect.any(Number), name: "garden.jpg" }]);
});

test("a picture this browser can't open says so, and nothing is attached", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.locator(".bar input[type=file]").setInputFiles({ name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a picture at all") });
  await expect(page.getByText("broken.jpg can't be opened here.")).toBeVisible();
  await expect(page.locator(".attachment")).toHaveCount(0);
});
