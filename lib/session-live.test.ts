import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { decideLive, sessionLiveness, _resetSessionLiveCache } from "./session-live";

beforeEach(() => _resetSessionLiveCache());
const s = { email: "a@x.test", role: "ADMIN", iat: 1000 };

test("decideLive: revoked when the account is gone, the cut-off is later, or the role drifted; live otherwise", () => {
  assert.equal(decideLive(s, null), "revoked");
  assert.equal(decideLive(s, { role: "ADMIN", sessionsValidAfter: 0 }), "live");
  assert.equal(decideLive(s, { role: "ADMIN", sessionsValidAfter: 1000 }), "live");
  assert.equal(decideLive(s, { role: "ADMIN", sessionsValidAfter: 1001 }), "revoked");
  assert.equal(decideLive(s, { role: "VIEWER", sessionsValidAfter: 0 }), "revoked");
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
  assert.equal(await sessionLiveness(s, look, 50_500), "live"); // within 2 s: cached
  assert.equal(n, 1);
  assert.equal(await sessionLiveness(s, look, 53_000), "live"); // expired: asks again
  assert.equal(n, 2);
});

test("a cached 'revoked' answer is applied to a different session of the same account", async () => {
  const look = async () => ({ role: "VIEWER", sessionsValidAfter: 0 });
  assert.equal(await sessionLiveness(s, look, 70_000), "revoked");
  assert.equal(await sessionLiveness({ ...s, role: "VIEWER", iat: 5 }, look, 70_100), "live");
});
