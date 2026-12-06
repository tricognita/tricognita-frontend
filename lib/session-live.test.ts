import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { decideLive, sessionLiveness, _resetSessionLiveCache, TTL_MS } from "./session-live";

beforeEach(() => _resetSessionLiveCache());
const s = { email: "a@x.test", role: "ADMIN", iat: 1000 };

test("decideLive: revoked when the account is gone, the cut-off is later, or the role drifted; live otherwise", () => {
  assert.equal(decideLive(s, null), "revoked");
  assert.equal(decideLive(s, { role: "ADMIN", sessionsValidAfter: 0 }), "live");
  assert.equal(decideLive(s, { role: "ADMIN", sessionsValidAfter: 1000 }), "live");
  assert.equal(decideLive(s, { role: "ADMIN", sessionsValidAfter: 1001 }), "revoked");
  assert.equal(decideLive(s, { role: "VIEWER", sessionsValidAfter: 0 }), "revoked");
});

test("fresh: a cached 'live' verdict is not reused, so a demotion is seen at once", async () => {
  let role = "ADMIN";
  let n = 0;
  const look = async () => { n++; return { role, sessionsValidAfter: 0 }; };
  assert.equal(await sessionLiveness(s, look, 70_000), "live"); // primes the cache
  role = "VIEWER"; // demoted
  assert.equal(await sessionLiveness(s, look, 70_100), "live", "an ordinary request inside the TTL still uses the cache");
  assert.equal(await sessionLiveness(s, look, 70_100, { fresh: true }), "revoked");
  assert.equal(n, 2);
});

test("fresh: does not join a lookup that was already in flight before the change", async () => {
  let release!: () => void;
  const stale = new Promise<void>((r) => { release = r; });
  let call = 0;
  const look = async () => {
    call++;
    if (call === 1) { await stale; return { role: "ADMIN", sessionsValidAfter: 0 }; } // started before the demotion
    return { role: "VIEWER", sessionsValidAfter: 0 };
  };
  const early = sessionLiveness(s, look, 80_000);
  const fresh = sessionLiveness(s, look, 80_001, { fresh: true });
  assert.equal(await fresh, "revoked");
  release();
  assert.equal(await early, "live");
  assert.equal(call, 2);
  // The early (older) answer finished last but did not replace the newer one in the cache.
  assert.equal(await sessionLiveness(s, look, 80_500), "revoked");
  assert.equal(call, 2);
});

test("fresh: an unavailable lookup fails closed and is not cached", async () => {
  let n = 0;
  const look = async () => { n++; if (n === 2) throw new Error("down"); return { role: "ADMIN", sessionsValidAfter: 0 }; };
  assert.equal(await sessionLiveness(s, look, 90_000), "live");
  assert.equal(await sessionLiveness(s, look, 90_100, { fresh: true }), "unavailable");
  assert.equal(await sessionLiveness(s, look, 90_200, { fresh: true }), "live");
});

test("a lookup failure is 'unavailable' and is not cached", async () => {
  let n = 0;
  const flaky = async () => { n++; if (n === 1) throw new Error("down"); return { role: "ADMIN", sessionsValidAfter: 0 }; };
  assert.equal(await sessionLiveness(s, flaky, 10_000), "unavailable");
  assert.equal(await sessionLiveness(s, flaky, 10_001), "live");
  assert.equal(n, 2);
});

test("the lookup is cached briefly and concurrent callers share one call", async () => {
  let n = 0;
  const look = async () => { n++; await new Promise((r) => setTimeout(r, 20)); return { role: "ADMIN", sessionsValidAfter: 0 }; };
  const r = await Promise.all([1, 2, 3, 4].map(() => sessionLiveness(s, look, 50_000)));
  assert.deepEqual(r, ["live", "live", "live", "live"]);
  assert.equal(n, 1);
  assert.equal(await sessionLiveness(s, look, 50_500), "live"); // inside the TTL: cached
  assert.equal(n, 1);
  assert.equal(await sessionLiveness(s, look, 50_000 + TTL_MS + 1_000), "live"); // expired: asks again
  assert.equal(n, 2);
});

test("a cached 'revoked' answer is applied to a different session of the same account", async () => {
  const look = async () => ({ role: "VIEWER", sessionsValidAfter: 0 });
  assert.equal(await sessionLiveness(s, look, 70_000), "revoked");
  assert.equal(await sessionLiveness({ ...s, role: "VIEWER", iat: 5 }, look, 70_100), "live");
});

import { profileErrorRetryable, ProfileUpstreamError, ProfileConfigError, liveCheck } from "./session-live";

test("profileErrorRetryable: a booting machine is retried; a refusal or a missing setting is not", () => {
  for (const code of [502, 503, 504]) assert.equal(profileErrorRetryable(new ProfileUpstreamError(code)), true);
  for (const code of [400, 401, 403, 500]) assert.equal(profileErrorRetryable(new ProfileUpstreamError(code)), false);
  assert.equal(profileErrorRetryable(new ProfileConfigError("INTERNAL_SERVICE_KEY not configured")), false);
  assert.equal(profileErrorRetryable(new DOMException("The operation timed out", "TimeoutError")), true);
  assert.equal(profileErrorRetryable(new TypeError("fetch failed")), true);
});

test("liveCheck returns the profile (with the module grant) from the same lookup as the verdict", async () => {
  let n = 0;
  const look = async () => { n++; return { role: "VIEWER", sessionsValidAfter: 0, modules: ["Findings"] }; };
  const r = await liveCheck({ email: "v@x.test", role: "VIEWER", iat: 1000 }, look, 90_000);
  assert.equal(r.liveness, "live");
  assert.deepEqual(r.profile?.modules, ["Findings"]);
  const failing = await liveCheck({ email: "w@x.test", role: "VIEWER", iat: 1000 }, async () => { throw new Error("down"); }, 90_000);
  assert.equal(failing.liveness, "unavailable");
  assert.equal(failing.profile, null);
  assert.equal(n, 1);
});

import { livenessDecidedByHandler, parseLiveProfile } from "./session-live";

test("PERF-1: /api/auth/me is decided by its handler, so the edge does not look the profile up a second time", () => {
  assert.equal(livenessDecidedByHandler("/api/auth/me"), true);
  for (const p of ["/api/auth/mfa", "/api/auth/me/x", "/api/controls", "/api/auth/account", "/api/auth/logout"]) assert.equal(livenessDecidedByHandler(p), false, p);
});

test("PERF-1: the cache TTL stays within the 15 s ceiling", () => {
  assert.ok(TTL_MS > 0 && TTL_MS <= 15_000);
});

test("PERF-1: a verdict is reused inside the TTL and re-asked after it", async () => {
  let n = 0;
  const look = async () => { n++; return { role: "ADMIN", sessionsValidAfter: 0 }; };
  await sessionLiveness(s, look, 1_000_000);
  await sessionLiveness(s, look, 1_000_000 + TTL_MS - 1);
  assert.equal(n, 1);
  await sessionLiveness(s, look, 1_000_000 + TTL_MS + 1);
  assert.equal(n, 2);
});

test("PERF-1: a missing or deactivated account is never cached", async () => {
  let n = 0;
  const gone = async () => { n++; return null; };
  assert.equal(await sessionLiveness(s, gone, 2_000_000), "revoked");
  assert.equal(await sessionLiveness(s, gone, 2_000_100), "revoked");
  assert.equal(n, 2);
});

test("PERF-1: concurrent requests for one account share one lookup", async () => {
  let n = 0;
  const look = async () => { n++; await new Promise((r) => setTimeout(r, 5)); return { role: "ADMIN", sessionsValidAfter: 0 }; };
  const all = await Promise.all(Array.from({ length: 8 }, () => sessionLiveness(s, look, 3_000_000)));
  assert.deepEqual(new Set(all), new Set(["live"]));
  assert.equal(n, 1);
});

test("parseLiveProfile: inactive accounts are null; modules must be strings", () => {
  assert.equal(parseLiveProfile({ role: "ADMIN", status: "suspended" }), null);
  assert.deepEqual(parseLiveProfile({ role: "ADMIN", status: "active", sessions_valid_after: 5, modules: ["Findings"] }), { role: "ADMIN", sessionsValidAfter: 5, modules: ["Findings"] });
  assert.equal(parseLiveProfile({ role: "ADMIN", modules: [1] })?.modules, null);
});
