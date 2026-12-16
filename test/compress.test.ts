import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

const { compressText } = await import("../server/compress.ts");

const app = express();
app.use(compressText());
const body = { words: "the kettle by the window ".repeat(500) };
app.get("/api/sessions", (_req, res) => res.json(body));
app.get("/api/sent/:id", (_req, res) => res.type("text/plain").send(body.words));
app.get("/api/m/:machine/sent/:id", (_req, res) => res.type("text/plain").send(body.words));
app.get("/api/tiny", (_req, res) => res.json({ ok: true }));

const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(() => server.close());

const get = (p: string, headers: Record<string, string> = {}) =>
  new Promise<http.IncomingMessage>((resolve, reject) => http.get(base + p, { headers }, resolve).on("error", reject));

test("JSON goes packed to a browser that takes it, and as it is to one that doesn't", async () => {
  const gz = await get("/api/sessions", { "accept-encoding": "gzip" });
  assert.equal(gz.headers["content-encoding"], "gzip");
  gz.resume();
  const br = await get("/api/sessions", { "accept-encoding": "br, gzip" });
  assert.equal(br.headers["content-encoding"], "br");
  br.resume();
  const plain = await get("/api/sessions", { "accept-encoding": "identity" });
  assert.equal(plain.headers["content-encoding"], undefined);
  plain.resume();
});

test("files Claude sent, here or from another machine, small answers and ranges stay as they are", async () => {
  for (const p of ["/api/sent/abc", "/api/m/studio-pc/sent/abc", "/api/tiny"]) {
    const r = await get(p, { "accept-encoding": "gzip" });
    assert.equal(r.headers["content-encoding"], undefined, p);
    r.resume();
  }
  const ranged = await get("/api/sessions", { "accept-encoding": "gzip", range: "bytes=0-10" });
  assert.equal(ranged.headers["content-encoding"], undefined);
  ranged.resume();
});
