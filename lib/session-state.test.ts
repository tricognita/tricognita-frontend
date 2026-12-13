import test from "node:test";
import assert from "node:assert/strict";
import { nextSessionRetry, sessionRetryDelayMs, shellIdentity, SESSION_RETRY_MAX } from "./session-state";

const mid = () => 0.5; // factor exactly 1.0

test("D-3: retries back off exponentially, are capped, and are bounded", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => sessionRetryDelayMs(n, mid)), [1000, 2000, 4000, 8000, 15000]);
  assert.equal(sessionRetryDelayMs(20, mid), 15000);
  assert.notEqual(nextSessionRetry(SESSION_RETRY_MAX - 1, mid), null);
  assert.equal(nextSessionRetry(SESSION_RETRY_MAX, mid), null);
});

test("D-3: jitter stays within +-15 percent", () => {
  assert.equal(sessionRetryDelayMs(1, () => 0), 1700);
  assert.equal(sessionRetryDelayMs(1, () => 1), 2300);
});

test("D-3: a known role is ready, even while a refresh or an error is pending", () => {
  assert.equal(shellIdentity({ role: "ADMIN", isLoading: true, unavailable: false, isAuthenticated: true }), "ready");
  assert.equal(shellIdentity({ role: "ADMIN", isLoading: false, unavailable: true, isAuthenticated: true }), "ready");
});

test("D-3: no role is never rendered as a final navigation", () => {
  assert.equal(shellIdentity({ role: null, isLoading: true, unavailable: false, isAuthenticated: false }), "loading");
  assert.equal(shellIdentity({ role: null, isLoading: false, unavailable: true, isAuthenticated: false }), "unavailable");
  assert.equal(shellIdentity({ role: null, isLoading: false, unavailable: false, isAuthenticated: true }), "unavailable");
  assert.equal(shellIdentity({ role: null, isLoading: false, unavailable: false, isAuthenticated: false }), "signed-out");
});
