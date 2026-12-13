import test from "node:test";
import assert from "node:assert/strict";
import { KEEPALIVE_INTERVAL_MS, keepAliveDue, shouldTryResume } from "./session-refresh";

test("AUD-12: the keep-alive renews well inside the 15-minute access token", () => {
  assert.ok(KEEPALIVE_INTERVAL_MS < 15 * 60_000 - 2 * 60_000, "leave at least two minutes of margin");
  const t0 = 1_000_000;
  assert.equal(keepAliveDue(t0, t0 + KEEPALIVE_INTERVAL_MS - 1, true), false);
  assert.equal(keepAliveDue(t0, t0 + KEEPALIVE_INTERVAL_MS, true), true);
  assert.equal(keepAliveDue(t0, t0 + 3 * KEEPALIVE_INTERVAL_MS, false), false, "a hidden tab does not refresh");
});

test("AUD-12: the login page resumes only a session middleware bounced, never one ended on purpose", () => {
  const p = (q: string) => new URLSearchParams(q);
  assert.equal(shouldTryResume(p("next=/dashboard/findings")), true);
  assert.equal(shouldTryResume(p("")), false, "a plain visit to /login signs in normally");
  assert.equal(shouldTryResume(p("next=/dashboard&expired=1")), false);
  assert.equal(shouldTryResume(p("next=/dashboard&deleted=1")), false);
  assert.equal(shouldTryResume(p("next=/dashboard&mfa=enrolled")), false);
  assert.equal(shouldTryResume(p("next=/dashboard&mfa=recovery")), false);
});
