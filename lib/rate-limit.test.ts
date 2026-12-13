import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import * as rl from "./rate-limit";

// Exercises the in-memory fallback: the test run has no Redis configured (the first test asserts the backend).

const T0 = 1_800_000_000_000;

beforeEach(() => rl._resetMemoryBuckets());

test("a check alone never allocates a bucket", async () => {
  for (let i = 0; i < 500; i++) {
    const r = await rl.checkLimit(`ip:198.51.100.${i}`, T0);
    assert.equal(r.allowed, true);
    assert.equal(r.backend, "memory");
  }
  assert.equal(rl._memoryBucketCount(), 0);
});

test("ten failures lock the key, and the lock is reported by checkLimit", async () => {
  for (let i = 0; i < 10; i++) await rl.recordFailure("login:victim", T0 + i);
  const r = await rl.checkLimit("login:victim", T0 + 20);
  assert.equal(r.allowed, false);
  assert.ok(r.retryAfterSeconds > 0);
});

test("distinct keys cannot grow the map past the cap", async () => {
  for (let i = 0; i < rl.MEMORY_BUCKET_CAP + 2_000; i++) await rl.recordFailure(`ip:k${i}`, T0);
  assert.ok(rl._memoryBucketCount() <= rl.MEMORY_BUCKET_CAP, `size ${rl._memoryBucketCount()}`);
});

test("flooding new keys does not evict an active lockout", async () => {
  for (let i = 0; i < 10; i++) await rl.recordFailure("login:victim", T0);
  assert.equal((await rl.checkLimit("login:victim", T0 + 1)).allowed, false);
  for (let i = 0; i < rl.MEMORY_BUCKET_CAP + 2_000; i++) await rl.recordFailure(`ip:flood${i}`, T0 + 1);
  assert.equal((await rl.checkLimit("login:victim", T0 + 2)).allowed, false, "lockout was evicted by the flood");
});

test("idle buckets are swept before anything live is evicted", async () => {
  for (let i = 0; i < rl.MEMORY_BUCKET_CAP; i++) await rl.recordFailure(`ip:old${i}`, T0);
  assert.equal(rl._memoryBucketCount(), rl.MEMORY_BUCKET_CAP);
  await rl.recordFailure("ip:new", T0 + 61_000);
  assert.equal(rl._memoryBucketCount(), 1);
});

test("clearOnSuccess removes the bucket", async () => {
  await rl.recordFailure("login:a", T0);
  await rl.clearOnSuccess("login:a");
  assert.equal(rl._memoryBucketCount(), 0);
});
