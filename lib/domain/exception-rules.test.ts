import test from "node:test";
import assert from "node:assert/strict";
import type { Exception } from "./entities";
import {
  EXCEPTION_MAX_DAYS,
  EXCEPTION_REASON_MAX,
  EXCEPTION_REASON_MIN,
  checkExceptionDraft,
  latestExpiryDate,
  mayApproveException,
  mayRevokeException,
  sameIdentity,
} from "./exception-rules";

const NOW = Date.parse("2026-12-30T12:00:00Z");

const sampleExc = (over: Partial<Exception> = {}): Exception => ({
  id: "exc-1",
  controlId: "TC-DATA-02",
  resourceIds: ["res-1"],
  reason: "Temporary waiver for scheduled migration",
  owner: "owner@example.invalid",
  requestedBy: "alice@example.invalid",
  createdAt: "2026-12-30T00:00:00Z",
  expiresAt: "2027-01-30T23:59:59Z",
  state: "PENDING",
  ...over,
});

test("checkExceptionDraft rejects missing control, short/long reason, past dates, and >180 day expiry", () => {
  const empty = checkExceptionDraft({ controlId: "", reason: "short", expiresOn: "" }, NOW);
  assert.ok(empty.errors.controlId);
  assert.ok(empty.errors.reason);
  assert.ok(empty.errors.expiresOn);
  assert.equal(empty.expiresAt, undefined);

  const tooLong = checkExceptionDraft(
    { controlId: "TC-DATA-02", reason: "a".repeat(EXCEPTION_REASON_MAX + 1), expiresOn: "2027-01-10" },
    NOW,
  );
  assert.ok(tooLong.errors.reason);

  const past = checkExceptionDraft(
    { controlId: "TC-DATA-02", reason: "x".repeat(EXCEPTION_REASON_MIN), expiresOn: "2026-12-29" },
    NOW,
  );
  assert.match(past.errors.expiresOn ?? "", /future/);

  const beyondMax = checkExceptionDraft(
    { controlId: "TC-DATA-02", reason: "x".repeat(EXCEPTION_REASON_MIN), expiresOn: "2027-07-15" },
    NOW,
  );
  assert.match(beyondMax.errors.expiresOn ?? "", new RegExp(`${EXCEPTION_MAX_DAYS} days`));
});

test("checkExceptionDraft clamps expiry inside the 180-day limit on the final permitted day", () => {
  const lastDay = latestExpiryDate(NOW);
  const ok = checkExceptionDraft(
    { controlId: "TC-DATA-02", reason: "valid justification text", expiresOn: lastDay },
    NOW,
  );
  assert.deepEqual(ok.errors, {});
  assert.ok(ok.expiresAt);
  assert.ok(Date.parse(ok.expiresAt) < NOW + EXCEPTION_MAX_DAYS * 86_400_000);
});

test("sameIdentity, mayApproveException, and mayRevokeException enforce separation of duties and state bounds", () => {
  assert.equal(sameIdentity(" Alice@Example.Invalid ", "alice@example.invalid"), true);
  assert.equal(sameIdentity("", ""), false);
  assert.equal(sameIdentity(null, "alice@example.invalid"), false);

  // Requester cannot self-approve.
  assert.equal(mayApproveException(sampleExc(), "ALICE@example.invalid", true), false);
  // Different manager may approve only PENDING.
  assert.equal(mayApproveException(sampleExc(), "bob@example.invalid", true), true);
  assert.equal(mayApproveException(sampleExc(), "bob@example.invalid", false), false);
  assert.equal(mayApproveException(sampleExc({ state: "ACTIVE" }), "bob@example.invalid", true), false);

  // Revoke only for managers on PENDING or ACTIVE.
  assert.equal(mayRevokeException(sampleExc({ state: "PENDING" }), true), true);
  assert.equal(mayRevokeException(sampleExc({ state: "ACTIVE" }), true), true);
  assert.equal(mayRevokeException(sampleExc({ state: "EXPIRED" }), true), false);
  assert.equal(mayRevokeException(sampleExc({ state: "REVOKED" }), true), false);
  assert.equal(mayRevokeException(sampleExc({ state: "ACTIVE" }), false), false);
});
