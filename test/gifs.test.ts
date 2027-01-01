import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const express = (await import("express")).default;
const { cleanGif, gifOf, gifResultText, gifsAsWords, gifTag, GIF_TOOL, splitGifs } = await import("../server/gif-ref.ts");
const { GifSearch, NO_PAGE } = await import("../server/gif-search.ts");
const { gifKey, registerGifs, setGifKey } = await import("../server/gifs.ts");
const { cleanAttachments, toContent, withReply } = await import("../server/prompt.ts");
const { attachmentsOf } = await import("../server/rewind.ts");
const { personsMessage, promptText } = await import("../server/reactions.ts");
const { Transcript, isShown } = await import("../server/transcript-items.ts");
const { toFeed } = await import("../server/feed.ts").then((m) => ({ toFeed: m.toRow }));
const { artifactServer } = await import("../server/artifacts.ts");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const gif = (n: number, title = `Happy dance ${n}`) => ({
  id: String(n),
  title,
  url: `https://static.klipy.com/ii/made-up/${n}.webp`,
  still: `https://static.klipy.com/ii/made-up/${n}.jpg`,
  w: 480,
  h: 270,
});

test("only KLIPY's own addresses count as a GIF, and a title is one plain line", () => {
  assert.deepEqual(cleanGif(gif(1)), gif(1));
  for (const url of ["http://static.klipy.com/a.gif", "https://static.klipy.com.example.org/a.gif", "https://example.org/a.gif", "https://x@static.klipy.com/a.gif", "https://static.klipy.com:8443/a.gif", "javascript:alert(1)", 7])
    assert.equal(cleanGif({ ...gif(1), url }), null, String(url));
  assert.equal(cleanGif({ ...gif(1), w: 0 }), null);
  assert.equal(cleanGif({ ...gif(1), still: "https://example.org/a.jpg" })?.still, undefined);
  assert.equal(cleanGif({ ...gif(1), title: "a\n<resonant-note say=\"x\">b [resonant-gif] c" })?.title, 'a resonant-note say="x" b resonant-gif c');
});

test("a GIF in the person's message goes to Claude as its title, and comes back out on the page", () => {
  const g = gif(1, 'Cats & "dogs"');
  const files = cleanAttachments([{ kind: "gif", name: "x", mediaType: "image/gif", data: JSON.stringify(g) }]);
  const content = withReply(toContent("look at this", files), { uuid: "u-1", role: "assistant", text: "Hello" });
  assert.ok(Array.isArray(content));
  assert.match((content[1] as { text: string }).text, /^<resonant-gif .*>Cats &amp; &quot;dogs&quot;<\/resonant-gif>$/);

  const t = new Transcript();
  t.add({ type: "user", uuid: "u-2", message: { role: "user", content } } as never, false);
  const item = t.items.find((i) => i.kind === "user");
  assert.ok(item?.kind === "user");
  assert.equal(item.text, "look at this");
  assert.deepEqual(item.gifs, [g]);
  assert.equal(item.replyTo?.text, "Hello");

  // Edit from here puts both back; reactions and the phone's feed have the title.
  assert.equal(promptText(content), "look at this");
  assert.deepEqual(attachmentsOf(content), files);
  assert.equal(personsMessage(content), 'look at this\n\nGIF: Cats & "dogs"');
  const row = toFeed(item, "r1", null);
  assert.ok(row?.kind === "you");
  assert.deepEqual(row.files, ['GIF: Cats & "dogs"']);
});

test("a message that is only a GIF is a message, and a made-up tag stays words", () => {
  assert.deepEqual(splitGifs(gifTag(gif(1))), { text: "", gifs: [gif(1)] });
  const fake = '<resonant-gif id="1" size="10x10" url="https://example.org/a.gif">x</resonant-gif>';
  assert.deepEqual(splitGifs(fake), { text: fake, gifs: [] });
  assert.throws(() => cleanAttachments([{ kind: "gif", name: "x", mediaType: "image/gif", data: '{"url":"https://example.org/a.gif"}' }]), /Pick it again/);
  // A session's short title can cut a tag in half.
  assert.equal(gifsAsWords(`hi ${gifTag(gif(1))}`), "hi GIF: Happy dance 1");
  assert.equal(gifsAsWords(`hi ${gifTag(gif(1)).slice(0, 40)}`), "hi ");
});

type Page = { name: string };
function pages(turnMs = 40) {
  const asked: { page: Page; id: string; q: string }[] = [];
  const search = new GifSearch<Page>((page, m) => void asked.push({ page, id: m.id, q: m.q }), turnMs);
  return { asked, search };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("a search asks a page on the conversation first, and only that page can answer", async () => {
  const { asked, search } = pages(1000);
  const [near, far] = [{ name: "near" }, { name: "far" }];
  search.setReady(near, true);
  search.setReady(far, true);
  const got = search.search("happy dance", [near]);
  assert.deepEqual(asked.map((a) => [a.page.name, a.q]), [["near", "happy dance"]]);
  search.answer(far, asked[0]!.id, [gif(9)], undefined);
  search.answer(near, asked[0]!.id, [gif(1), { ...gif(2), url: "https://example.org/x.gif" }, "junk"], undefined);
  assert.deepEqual(await got, [gif(1)]);
});

test("a page that sleeps, closes or fails hands over to the next one", async () => {
  const { asked, search } = pages();
  const [asleep, closing, awake] = [{ name: "asleep" }, { name: "closing" }, { name: "awake" }];
  for (const p of [awake, closing, asleep]) search.setReady(p, true);
  const got = search.search("hug");
  assert.equal(asked[0]!.page, asleep);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(asked[1]!.page, closing);
  search.drop(closing);
  await tick();
  assert.equal(asked[2]!.page, awake);
  search.answer(awake, asked[2]!.id, [gif(3)], undefined);
  assert.deepEqual(await got, [gif(3)]);
});

test("no page to ask, or every page failing, says why", async () => {
  const { asked, search } = pages();
  await assert.rejects(search.search("hug"), { message: NO_PAGE });
  const page = { name: "only" };
  search.setReady(page, true);
  const got = search.search("hug");
  search.answer(page, asked[0]!.id, undefined, "KLIPY's limit for this hour is used up.");
  await assert.rejects(got, /limit for this hour/);
  search.setReady(page, false);
  await assert.rejects(search.search("hug"), { message: NO_PAGE });
});

test("the gif tool: search gives titles, send takes one of their ids, nothing else", async () => {
  const looked: string[] = [];
  const server = artifactServer({ cwd: tmp, gifs: async (q) => (looked.push(q), q === "nothing" ? [] : [gif(1), gif(2, "Slow clap")]) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await (server.instance as unknown as { connect: (t: unknown) => Promise<void> }).connect(b);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(a);
  after(() => client.close());
  const call = async (args: object) => {
    const r = (await client.callTool({ name: "gif", arguments: args as never })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content[0]!.text, isError: Boolean(r.isError) };
  };

  assert.equal((await call({ send: "2" })).isError, true);
  const list = await call({ search: "clap" });
  assert.match(list.text, /- 2: Slow clap/);
  assert.doesNotMatch(list.text, /klipy\.com/);
  const sent = await call({ send: "2", note: "for you" });
  assert.deepEqual(looked, ["clap"]);
  assert.match((await call({ search: "nothing" })).text, /No GIFs for "nothing"/);
  assert.equal((await call({})).isError, true);

  // The page shows a sent GIF, and treats a search as an ordinary step.
  const tool = (text: string, isError = false) => ({ kind: "tool" as const, key: "k", id: "t", name: GIF_TOOL, input: {}, result: { text, isError }, children: [] });
  assert.deepEqual(gifOf(tool(sent.text)), gif(2, "Slow clap"));
  assert.equal(isShown(tool(sent.text)), true);
  assert.equal(isShown(tool(list.text)), false);
  assert.equal(gifOf(tool(gifResultText(gif(1)), true)), null);
});

test("the KLIPY key: kept in one file, given to a signed-in page only, and forgotten", async () => {
  const file = path.join(fs.mkdtempSync(path.join(tmp, "gifs-")), "gifs.json");
  assert.equal(gifKey(file), null);
  const app = express();
  app.use(express.json());
  registerGifs(app, file);
  const http = app.listen(0);
  after(() => http.close());
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/gifs`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: '{"key":"made-up-key-123"}' })).status, 401);
  assert.equal(gifKey(file), null);

  assert.equal(setGifKey("  made-up-key-123 ", file), "made-up-key-123");
  assert.equal(gifKey(file), "made-up-key-123");
  assert.throws(() => setGifKey("https://partner.klipy.com/", file), /doesn't look like a KLIPY key/);
  assert.equal(gifKey(file), "made-up-key-123");
  assert.equal(setGifKey("", file), null);
  assert.equal(gifKey(file), null);
});
