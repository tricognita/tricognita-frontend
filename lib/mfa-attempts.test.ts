import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import * as rl from "./rate-limit";
import { mfaCodeLimitKey, withMfaCodeLimit } from "./mfa-attempts";

// In-memory limiter (no Redis in the test run), same as lib/rate-limit.test.ts. Synthetic accounts only.
const T0 = 1_800_000_000_000;
beforeEach(() => rl._resetMemoryBuckets());

test("repeated wrong codes lock the account's code checks, and the locked attempt never reaches Go", async () => {
  let calls = 0;
  const wrong = async () => { calls++; return "invalid_code" as const; };
  for (let i = 0; i < 10; i++) {
    const r = await withMfaCodeLimit("victim@x.test", wrong, () => T0 + i);
    assert.deepEqual(r, { limited: false, result: "invalid_code" });
  }
  const locked = await withMfaCodeLimit("victim@x.test", async () => { calls++; return "ok" as const; }, () => T0 + 20);
  assert.equal(locked.limited, true);
  assert.ok(locked.limited && locked.retryAfterSeconds > 0);
  assert.equal(calls, 10, "a locked attempt must not be checked at all, not even a correct code");
});

test("a correct code clears earlier failures", async () => {
  for (let i = 0; i < 9; i++) await withMfaCodeLimit("a@x.test", async () => "invalid_code" as const, () => T0 + i);
  assert.deepEqual(await withMfaCodeLimit("a@x.test", async () => "ok" as const, () => T0 + 10), { limited: false, result: "ok" });
  for (let i = 0; i < 9; i++) {
    const r = await withMfaCodeLimit("a@x.test", async () => "invalid_code" as const, () => T0 + 20 + i);
    assert.equal(r.limited, false, `failure ${i} after a success must not be locked yet`);
  }
});

test("the lock is per account and case-insensitive", async () => {
  for (let i = 0; i < 10; i++) await withMfaCodeLimit("Victim@X.test", async () => "invalid_code" as const, () => T0 + i);
  assert.equal((await withMfaCodeLimit("victim@x.test", async () => "ok" as const, () => T0 + 20)).limited, true);
  assert.equal((await withMfaCodeLimit("other@x.test", async () => "ok" as const, () => T0 + 20)).limited, false);
  assert.equal(mfaCodeLimitKey(" A@B.test "), "mfa-code:a@b.test");
});

test("an outage is not counted as a wrong code", async () => {
  for (let i = 0; i < 15; i++) {
    await assert.rejects(withMfaCodeLimit("o@x.test", async () => { throw new Error("identity_unavailable"); }, () => T0 + i));
  }
  assert.equal((await withMfaCodeLimit("o@x.test", async () => "ok" as const, () => T0 + 30)).limited, false);
});
