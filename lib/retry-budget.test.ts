import { test } from "node:test";
import assert from "node:assert/strict";
import { retryWithinBudget } from "./retry-budget";

function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; }, advance: (ms: number) => { t += ms; } };
}
const opts = (c: ReturnType<typeof clock>, over = {}) => ({
  budgetMs: 20_000, perAttemptMs: 8_000, maxAttempts: 3, delayMs: 500, isRetryable: () => true, now: c.now, sleep: c.sleep, ...over,
});

test("a cold start: the first attempt times out, the second succeeds inside the budget", async () => {
  const c = clock(); const seen: number[] = [];
  const r = await retryWithinBudget(async (timeout) => {
    seen.push(timeout);
    if (seen.length === 1) { c.advance(timeout); throw new Error("timeout"); }
    return "ok";
  }, opts(c));
  assert.equal(r, "ok");
  assert.deepEqual(seen, [8000, 8000]);
});

test("the budget caps the total: each attempt gets at most what remains, and the last error is thrown", async () => {
  const c = clock(); const seen: number[] = [];
  await assert.rejects(retryWithinBudget(async (timeout) => { seen.push(timeout); c.advance(timeout); throw new Error("slow"); }, opts(c)), /slow/);
  assert.ok(seen.every((x) => x <= 8000));
  assert.ok(seen.reduce((a, b) => a + b, 0) <= 20_000, `attempts used ${seen}`);
});

test("a non-retryable error is thrown at once, without a second attempt", async () => {
  const c = clock(); let n = 0;
  await assert.rejects(retryWithinBudget(async () => { n++; throw new Error("config"); }, opts(c, { isRetryable: () => false })), /config/);
  assert.equal(n, 1);
});

test("never more than maxAttempts", async () => {
  const c = clock(); let n = 0;
  await assert.rejects(retryWithinBudget(async () => { n++; throw new Error("x"); }, opts(c, { maxAttempts: 2 })));
  assert.equal(n, 2);
});
