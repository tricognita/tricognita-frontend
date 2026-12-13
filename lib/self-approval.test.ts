import test from "node:test";
import assert from "node:assert/strict";
import { isOwnRequest } from "./self-approval";

test("AUD-26: the proposer is recognised whatever the case or spacing", () => {
  assert.equal(isOwnRequest("Admin@Example.invalid", " admin@example.invalid "), true);
  assert.equal(isOwnRequest("a@example.invalid", "b@example.invalid"), false);
});

test("an unknown proposer or viewer is never treated as the same person", () => {
  assert.equal(isOwnRequest("", ""), false);
  assert.equal(isOwnRequest(undefined, "a@example.invalid"), false);
  assert.equal(isOwnRequest("a@example.invalid", null), false);
});
