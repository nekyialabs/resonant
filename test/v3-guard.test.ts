import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.ts";

const { v3Leftovers, v3Message } = await import("../server/v3-guard.ts");

test("a folder with Resonant 3's settings or database is found, and the message says how to go back", () => {
  const root = fs.mkdtempSync(path.join(tmp, "v3-"));
  const data = path.join(root, "data");
  fs.mkdirSync(data);
  assert.deepEqual(v3Leftovers(root, data), [], "a fresh folder starts");
  fs.writeFileSync(path.join(data, "settings.json"), "{}");
  assert.deepEqual(v3Leftovers(root, data), [], "Resonant 4's own files are fine");
  fs.writeFileSync(path.join(data, "resonant.db"), "");
  fs.writeFileSync(path.join(root, "resonant.yaml"), "");
  const found = v3Leftovers(root, data);
  assert.deepEqual(found, [path.join(root, "resonant.yaml"), path.join(data, "resonant.db")]);
  assert.match(v3Message(found), /git checkout v3/);
});
