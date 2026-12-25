import { test } from "node:test";
import assert from "node:assert/strict";
import { MFA_LABEL, parseReview, parseReviews, reviewError } from "./access-reviews";
import { ApiError } from "./client";

const entry = { user_id: "u1", email: "a@a.test", name: "A", role: "VIEWER", mfa: "on", last_sign_in: "2030-01-01T00:00:00Z", api_keys: [], state: "pending", own: false };
const wire = (e: object = {}, extra: object = {}) => ({
  id: "r1", as_of: "2030-01-01T00:00:00Z", opened_by: "b@a.test", due_date: "2030-02-01", overdue: false, completed_at: null,
  total: 1, undecided: 1, keys_without_creator: 0, entries: [{ ...entry, ...e }], ...extra,
});

test("a value that is missing or unrecognised is unknown, never filled in", () => {
  const [e] = parseReview(wire({ mfa: "maybe", last_sign_in: null, api_keys: null })).entries;
  assert.deepEqual([e.mfa, e.lastSignIn, e.apiKeys], ["unknown", null, null]);
  assert.match(MFA_LABEL[e.mfa], /unknown/);
});

test("an unrecognised state or a short list is an error, not a reviewed entry", () => {
  assert.throws(() => parseReview(wire({ state: "approved" })));
  assert.throws(() => parseReview(wire({ state: undefined })));
  assert.throws(() => parseReview(wire({}, { total: 2 })));
  assert.throws(() => parseReview(wire({}, { entries: undefined })));
  assert.throws(() => parseReviews({}));
  assert.equal(parseReviews({ reviews: [] }).length, 0);
});

test("refusals are put into words", () => {
  assert.match(reviewError(new ApiError(409, "x", "last_admin")), /last administrator/);
  assert.match(reviewError(new Error("boom")), /could not be completed/);
});
