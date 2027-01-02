import { test } from "node:test";
import assert from "node:assert/strict";
import { forPage, withoutContextNotes } from "../server/hidden-notes.ts";

// The HUD Resonant adds to the person's messages for the agent, and the lines before it (context,
// Keep, Home) that older conversations hold, never reach a page, even one older than this machine.
const hud = '<resonant-hud>\nSaturday 12 Dec, 08:12 · a new chat\nIn reach    react · Home\n</resonant-hud>';
const home = '<resonant-home part="afternoon" now="12:02">Home · Your mantel hasn\'t changed in 12 hours ("Just past midnight...").</resonant-home>';
const keep = '<resonant-keep day="2026-12-13" now="12:02">Owed: nothing open.</resonant-keep>';
const context = '<resonant-context percent="60">Your context window is 60% full.</resonant-context>\n\n';

test("a message saved with the lines as their own blocks keeps only the person's words", () => {
  const msg = { type: "user", uuid: "u1", message: { role: "user", content: [{ type: "text", text: `${keep}\n${home}` }, { type: "text", text: "Good morning" }] } };
  const out = forPage(msg);
  assert.deepEqual(out.message.content, [{ type: "text", text: "Good morning" }]);
  assert.equal(out.uuid, "u1");
  // The saved message itself is left alone: the agent still reads it.
  assert.match(msg.message.content[0]!.text, /resonant-home/);
});

test("the HUD comes out the same way", () => {
  const out = forPage({ type: "user", message: { content: [{ type: "text", text: hud }, { type: "text", text: "Good morning" }] } });
  assert.deepEqual(out.message.content, [{ type: "text", text: "Good morning" }]);
  assert.equal(withoutContextNotes(`${hud}\n\n/standup`), "/standup");
});

test("lines inside a block or a plain string come out, wherever they sit", () => {
  const inline = forPage({ type: "user", message: { content: [{ type: "text", text: `${context}${home}\n\nhello` }, { type: "image", source: {} }] } });
  assert.deepEqual(inline.message.content, [{ type: "text", text: "hello" }, { type: "image", source: {} }]);
  const plain = forPage({ type: "user", message: { content: `${context}hello` } });
  assert.equal(plain.message.content, "hello");
  assert.equal(withoutContextNotes(`a ${home} b`), "a b");
});

test("everything else comes back as it was", () => {
  const assistant = { type: "assistant", message: { content: [{ type: "text", text: home }] } };
  assert.equal(forPage(assistant), assistant);
  const plain = { type: "user", message: { content: [{ type: "text", text: "just words" }] } };
  assert.equal(forPage(plain), plain);
  const empty = { type: "user", message: { content: [{ type: "text", text: "" }, { type: "tool_result", content: "x" }] } };
  assert.equal(forPage(empty), empty);
  assert.equal(forPage(null), null);
});
