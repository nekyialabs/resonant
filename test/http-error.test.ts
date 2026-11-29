import { test } from "node:test";
import assert from "node:assert/strict";

const { isUnreachable, plainStatus, requestError } = await import("../web/src/httpError.ts");

test("a machine that's down is said in words, never as a bare status", () => {
  for (const status of [502, 503, 504]) {
    const err = requestError(status, {});
    assert.equal(err.message, "Resonant isn't answering right now. It may be restarting.");
    assert.equal(err.status, status);
    assert.equal(isUnreachable(err), true);
  }
  assert.doesNotMatch(plainStatus(418), /Request failed/);
});

test("what the server said wins, and its own 5xx errors aren't taken for a restart", () => {
  const relayed = requestError(502, { error: "VPS isn't answering right now. It may be restarting.", unreachable: true });
  assert.equal(relayed.message, "VPS isn't answering right now. It may be restarting.");
  assert.equal(isUnreachable(relayed), true);
  // A push service that refused: the machine answered, so nothing to wait for.
  const refused = requestError(502, { error: "The push service refused it: gone" });
  assert.equal(isUnreachable(refused), false);
  assert.equal(isUnreachable(requestError(500, {})), false);
  // fetch itself failing (no network) is a TypeError.
  assert.equal(isUnreachable(new TypeError("Failed to fetch")), true);
});
