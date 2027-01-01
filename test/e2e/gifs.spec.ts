import { deflateSync } from "node:zlib";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { composer, signIn } from "./helpers";

// GIFs both ways: the KLIPY key in Settings, the GIF button, and the agent's gif tool searching
// through the open page. Nothing reaches KLIPY: its answers and pictures are made up here.

const KEY = "made-up-klipy-key-000";

/** A small flat PNG (the browser doesn't mind that it's called .webp). */
function square(r: number, g: number, b: number): Buffer {
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const x of buf) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0]);
  const row = Buffer.from([0, ...Array.from({ length: 8 }, () => [r, g, b]).flat()]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: 8 }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** KLIPY, made up: says what was asked for, in the shape its API answers in. */
async function fakeKlipy(page: Page) {
  const asked: string[] = [];
  await page.route("https://api.klipy.com/**", (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q");
    asked.push(`${url.pathname.replace(KEY, "KEY")} ${q ?? ""}`.trim());
    if (!url.pathname.includes(KEY)) return route.fulfill({ status: 404, json: { result: false } });
    const n = Number(url.searchParams.get("page"));
    const item = (i: number) => {
      const at = (size: string, ext: string) => ({ url: `https://static.klipy.com/made-up/${n}-${i}-${size}.${ext}`, width: 480, height: 270, size: 1000 });
      return { id: n * 100 + i, slug: `g-${n}-${i}`, title: `${q ?? "popular"} ${n}.${i}`, type: "gif", file: { hd: { webp: at("hd", "webp"), jpg: at("hd", "jpg") }, sm: { webp: at("sm", "webp") } } };
    };
    return route.fulfill({ json: { result: true, data: { data: [item(1), { type: "ad", content: "x" }, item(2), item(3)], current_page: n, has_next: n < 2 } } });
  });
  await page.route("https://static.klipy.com/**", (route) => route.fulfill({ contentType: "image/png", body: square(226, 150, 84) }));
  return asked;
}

const setKey = (page: Page, key: string) =>
  page.evaluate((k) => fetch("/api/gifs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: k }) }).then((r) => r.ok), key);

async function newSession(page: Page, words: string) {
  await page.getByRole("button", { name: "New session" }).first().click();
  const first = page.getByPlaceholder("Describe what you want Claude to do");
  await first.fill(words);
  await first.press("Enter");
  await expect(page.getByText(`You said: ${words}`).first()).toBeVisible();
  await expect(composer(page)).toBeVisible();
}

test.afterEach(async ({ page }) => {
  await setKey(page, "").catch(() => {});
});

test("the key goes in Settings, and the GIF button comes with it", async ({ page }) => {
  await fakeKlipy(page);
  await signIn(page);
  const button = page.getByRole("button", { name: "Send a GIF" });
  await newSession(page, "gif settings");
  await expect(button).toHaveCount(0);

  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "General" }).first().click();
  const box = page.getByLabel("KLIPY key", { exact: true });
  await box.fill("some-other-key-111");
  await box.press("Enter");
  await expect(page.getByText(/a try didn't work: KLIPY didn't accept the key/)).toBeVisible();
  await box.fill(KEY);
  await box.press("Enter");
  await expect(page.getByText(/^It works\./)).toBeVisible();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(box).toHaveCount(0);
  await expect(button).toBeVisible();

  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "General" }).first().click();
  await page.getByRole("button", { name: "Forget the KLIPY key" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(button).toHaveCount(0);
});

test("pick a GIF and send it with words; it stays after a reload, and a tap pauses it", async ({ page }) => {
  const asked = await fakeKlipy(page);
  await signIn(page);
  await setKey(page, KEY);
  await page.reload();
  await newSession(page, "gif day one");

  await page.getByRole("button", { name: "Send a GIF" }).click();
  const picker = page.getByRole("dialog", { name: "Pick a GIF" });
  await expect(picker.getByRole("button", { name: "popular 1.1" })).toBeVisible();
  const search = picker.getByPlaceholder("Search KLIPY");
  await expect(search).toBeFocused();
  await search.fill("happy dance");
  // Enter searches; it never sends the message.
  await search.press("Enter");
  await expect(picker.getByRole("button", { name: /^happy dance/ })).toHaveCount(3);
  await picker.getByRole("button", { name: "More" }).click();
  await expect(picker.getByRole("button", { name: /^happy dance/ })).toHaveCount(6);
  const axe = await new AxeBuilder({ page }).include(".gif-pop").analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await picker.getByRole("button", { name: "happy dance 1.2" }).click();
  await expect(picker).toHaveCount(0);
  expect(asked.filter((a) => a.includes("search"))).toEqual(["/api/v1/KEY/gifs/search happy dance", "/api/v1/KEY/gifs/search happy dance"]);

  // In the box like a picture, then off with the words.
  await expect(page.getByRole("button", { name: "Remove happy dance 1.2" })).toBeVisible();
  await expect(composer(page)).toBeFocused();
  await composer(page).fill("me right now");
  await composer(page).press("Enter");
  const mine = page.locator(".u-msg", { hasText: "me right now" });
  const playing = mine.getByRole("button", { name: "Pause the GIF: happy dance 1.2" });
  await expect(playing).toBeVisible();
  // Claude gets the GIF as its title; the person's own message never shows how.
  await expect(page.getByText(/You said: me right now[\s\S]*happy dance 1\.2/)).toBeVisible();
  await expect(mine).not.toContainText("resonant-gif");

  await page.reload();
  await expect(playing.locator("img")).toHaveAttribute("src", /-hd\.webp$/);
  await playing.click();
  await expect(mine.getByRole("button", { name: "Play the GIF: happy dance 1.2" }).locator("img")).toHaveAttribute("src", /-hd\.jpg$/);
});

test("a GIF goes on its own too", async ({ page }) => {
  await fakeKlipy(page);
  await signIn(page);
  await setKey(page, KEY);
  await page.reload();
  await newSession(page, "gif day two");
  await page.getByRole("button", { name: "Send a GIF" }).click();
  await page.getByRole("button", { name: "popular 1.3" }).click();
  await composer(page).press("Enter");
  const mine = page.locator(".u-msg").filter({ has: page.getByRole("button", { name: "Pause the GIF: popular 1.3" }) });
  await expect(mine).toBeVisible();
  await expect(mine.locator(".u-bub")).toHaveCount(0);
});

test("the agent searches through this page and sends one", async ({ page }) => {
  const asked = await fakeKlipy(page);
  await signIn(page);
  await setKey(page, KEY);
  await page.reload();
  await newSession(page, "gif day three");
  await expect(page.getByRole("button", { name: "Send a GIF" })).toBeVisible();

  await composer(page).fill('resonant-tool resonant gif {"search":"slow clap"}');
  await composer(page).press("Enter");
  await expect.poll(() => asked).toContain("/api/v1/KEY/gifs/search slow clap");
  await expect(page.getByText("Done.").last()).toBeVisible();

  await composer(page).fill('resonant-tool resonant gif {"send":"102","note":"For you."}');
  await composer(page).press("Enter");
  const gif = page.getByRole("button", { name: "Pause the GIF: slow clap 1.2" });
  await expect(gif).toBeVisible();
  await expect(page.locator(".sent", { has: gif })).toContainText("via KLIPY");
  await expect(page.locator(".sent", { has: gif })).toContainText("For you.");
  await page.reload();
  await expect(gif).toBeVisible();
});

test("without a key the agent is told, not left waiting", async ({ page }) => {
  await fakeKlipy(page);
  await signIn(page);
  await newSession(page, "gif day four");
  await composer(page).fill('resonant-tool resonant gif {"search":"hug"}');
  await composer(page).press("Enter");
  await expect(page.getByText("That didn't work.")).toBeVisible();
});
