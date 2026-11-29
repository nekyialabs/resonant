import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tmp } from "./helpers.ts";

const { HomeStore, mergeCards, sameCard, cleanCard } = await import("../server/home.ts");
const { CardSync, machinePeer } = await import("../server/card-sync.ts");
const { registerHome } = await import("../server/home-routes.ts");
const peers = await import("../server/peers.ts");
const express = (await import("express")).default;

type Store = InstanceType<typeof HomeStore>;
type Peer = import("../server/card-sync.ts").CardPeer;
type Card = import("../server/home.ts").Card;

let dirNo = 0;
const store = (name: string) => new HomeStore(fs.mkdtempSync(path.join(tmp, `card-${name}-${++dirNo}-`)), undefined, undefined, () => name);
const YOU = { kind: "you" } as const;
const PNG = Buffer.from("\x89PNG fake selfie");

/** Another machine, in this process: what its routes would do, without HTTP. */
function local(id: string, s: Store, counts = { puts: 0 }): Peer {
  return {
    id,
    name: id,
    getCard: async () => s.get().card,
    getFile: async (f) => fs.readFileSync(s.filePath(f.id)!),
    putFile: async (f, data) => s.saveFileAs(f, data),
    putCard: async (c) => {
      counts.puts++;
      s.adoptCard(cleanCard(JSON.parse(JSON.stringify(c))));
      return s.get().card;
    },
  };
}

const card = (fields: Card["fields"], stamps: Card["stamps"], updatedAt: string, machine: string): Card => ({ fields, selfie: null, by: YOU, updatedAt, stamps, machine, agent: null });

test("merging keeps the newer change of each field, clears included, in either order", () => {
  const pc = card({ outfit: "grey hoodie", energy: "low" }, { outfit: "2026-11-27T08:00:00Z", energy: "2026-11-27T08:00:00Z" }, "2026-11-27T08:00:00Z", "pc");
  // The VPS changed the energy later, and cleared the outfit later still.
  const vps = card({ energy: "bright" }, { energy: "2026-11-27T09:00:00Z", outfit: "2026-11-27T09:30:00Z" }, "2026-11-27T09:30:00Z", "vps");
  const a = mergeCards(pc, vps);
  const b = mergeCards(vps, pc);
  assert.deepEqual(a.fields, { energy: "bright" }, "the later clear wins over the older outfit");
  assert.ok(sameCard(a, b), "the order doesn't matter");
  assert.equal(a.machine, "vps", "who changed it last comes with the newest change");

  // A card from before sharing has no stamps: what it has counts from when it changed, and
  // what it lacks counts as never set, so the first meeting loses nothing.
  const old = { fields: { nails: "dark cherry", energy: "flat" }, selfie: null, by: YOU, updatedAt: "2026-11-26T20:00:00Z" } as Card;
  const met = mergeCards(old, vps);
  assert.equal(met.fields.nails, "dark cherry", "a field only the old card has stays");
  assert.equal(met.fields.energy, "bright", "the newer change still wins");
  const oldPc = { fields: { outfit: "jumper" }, selfie: null, by: YOU, updatedAt: "2026-11-26T20:00:00Z" } as Card;
  const oldVps = { fields: { hair: "up" }, selfie: null, by: YOU, updatedAt: "2026-11-26T21:00:00Z" } as Card;
  assert.deepEqual(mergeCards(oldPc, oldVps).fields, { outfit: "jumper", hair: "up" }, "two old cards make one with both");
  assert.ok(sameCard(mergeCards(a, a), a), "merging with itself changes nothing");
});

test("a card from another machine is checked before it's taken in", () => {
  assert.throws(() => cleanCard(null), /Send a card/);
  assert.throws(() => cleanCard({ fields: { outfit: "x".repeat(500) } }), /longer than/);
  assert.throws(() => cleanCard({ selfie: { id: "../../etc/passwd", mime: "image/png" } }), /picture Resonant keeps/);
  const c = cleanCard({ fields: { outfit: "hoodie", nope: "dropped" }, stamps: { outfit: "2026-11-27T08:00:00Z", energy: "not a date" }, by: { kind: "root" } });
  assert.deepEqual(c.fields, { outfit: "hoodie" });
  assert.deepEqual(c.stamps, { outfit: "2026-11-27T08:00:00Z" });
  assert.equal(c.by, null);
  // A newer selfie whose picture isn't here yet is refused, so the page never shows a broken one.
  const s = store("strict");
  assert.throws(() => s.adoptCard({ ...c, selfie: { id: "abcdefabcdef", name: "s.png", mime: "image/png", bytes: 3 }, stamps: { selfie: "2030-01-01T00:00:00Z" } }), /isn't on this machine/);
});

test("your card reaches every machine through the one that holds their keys, and settles", async () => {
  const hub = store("pc");
  const a = store("vps");
  const b = store("vps-2");
  const counts = { puts: 0 };
  const sync = new CardSync(hub, () => [local("vps", a, counts), local("vps-2", b, counts)], () => {});

  // Changed on the hub: both machines get it, selfie picture first.
  hub.setCard({ outfit: "grey hoodie", room: "the sofa" }, YOU);
  hub.setSelfie(hub.saveFile("me.png", "image/png", PNG), YOU);
  await sync.syncAll();
  for (const s of [a, b]) {
    assert.equal(s.get().card.fields.outfit, "grey hoodie");
    assert.equal(s.get().card.machine, "pc");
    assert.deepEqual(fs.readFileSync(s.filePath(s.get().card.selfie!.id)!), PNG, "the selfie's picture came too");
  }

  // Changed on one machine (Claude there sets the energy): the hub hears, takes it, passes it on.
  a.setCard({ energy: "sleepy" }, { kind: "claude", sessionId: null });
  await sync.syncWith("vps");
  await sync.syncAll(); // what the hub's own change hook does next
  assert.equal(hub.get().card.fields.energy, "sleepy");
  assert.equal(b.get().card.fields.energy, "sleepy");
  assert.equal(b.get().card.fields.outfit, "grey hoodie", "the rest stays");

  // Apart, two machines change different fields; together again, both changes stay.
  b.setCard({ nails: "dark cherry" }, YOU);
  await new Promise((r) => setTimeout(r, 5));
  hub.setCard({ outfit: null }, YOU);
  await sync.syncWith("vps-2");
  await sync.syncAll();
  for (const s of [hub, a, b]) assert.deepEqual(s.get().card.fields, { nails: "dark cherry", energy: "sleepy", room: "the sofa" });
  assert.ok(sameCard(hub.get().card, a.get().card) && sameCard(a.get().card, b.get().card), "every machine agrees");

  // Nothing new: another round sends nothing.
  const before = counts.puts;
  await sync.syncAll();
  assert.equal(counts.puts, before);

  // A machine that can't be reached is skipped and said, not fatal.
  const said: string[] = [];
  const broken: Peer = { ...local("off", a), getCard: async () => Promise.reject(new Error("No answer in time")) };
  await new CardSync(hub, () => [broken], (m) => said.push(m)).syncAll();
  assert.match(said[0]!, /off: No answer in time/);
});

test("over HTTP with a peer key, as two Clods do it", async () => {
  const pc = store("pc-http");
  const vps = store("vps-http");
  const app = express();
  app.use(express.json());
  registerHome(app, vps, { runners: () => [], limits: () => [] });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { key } = peers.redeemPairingCode(peers.createPairingCode().code, "pc")!;
  const sync = new CardSync(pc, () => [machinePeer({ id: "vps", name: "vps", url, key })], () => {});

  assert.equal((await fetch(`${url}/api/home/card`)).status, 401, "not without a key");

  pc.setCard({ outfit: "the green dress" }, YOU);
  pc.setSelfie(pc.saveFile("me.png", "image/png", PNG), YOU);
  await sync.syncAll();
  assert.equal(vps.get().card.fields.outfit, "the green dress");
  const sid = vps.get().card.selfie!.id;
  const pic = await fetch(`${url}/api/home/files/${sid}`, { headers: { authorization: `Bearer ${key}` } });
  assert.deepEqual(Buffer.from(await pic.arrayBuffer()), PNG);

  // Changed on the VPS's own page: the PC takes it in when it hears.
  vps.setCard({ energy: "buzzing" }, YOU);
  await sync.syncWith("vps");
  assert.equal(pc.get().card.fields.energy, "buzzing");
  assert.equal(pc.get().card.machine, "vps-http");

  // A new selfie on the VPS replaces the PC's, and the old picture goes.
  const oldPc = pc.get().card.selfie!.id;
  vps.setSelfie(vps.saveFile("new.png", "image/png", Buffer.from("\x89PNG newer")), YOU);
  await sync.syncWith("vps");
  assert.notEqual(pc.get().card.selfie!.id, oldPc);
  assert.equal(pc.filePath(oldPc), null);

  // Bad input is refused with a reason.
  const bad = await fetch(`${url}/api/home/card/files/nothex`, { method: "PUT", headers: { authorization: `Bearer ${key}`, "content-type": "image/png" }, body: PNG });
  assert.equal(bad.status, 400);
});
