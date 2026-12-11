import test from "node:test";
import assert from "node:assert/strict";
import { createApiKey } from "./admin";
import { ApiError } from "./client";

const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });

function script(steps: Array<[number, unknown]>) {
  const seen: string[] = [];
  let i = 0;
  globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
    const [status, body] = steps[Math.min(i++, steps.length - 1)];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return seen;
}
const input = { name: "ci", scopes: ["scan:read" as const], expiry_days: 30 };
const fast = { sleep: async () => {} };
const KEY = "tck_" + "a".repeat(64);

test("AUD-9: a timed-out create is retried with the same Idempotency-Key and the user gets the key that exists", async () => {
  const seen = script([[504, { error: "backend_timeout" }], [409, { error: "still being created" }], [201, { id: "k1", key: KEY }]]);
  const made = await createApiKey(input, fast);
  assert.deepEqual(made, { id: "k1", key: KEY });
  assert.equal(seen.length, 3);
  assert.ok(seen[0].length >= 16);
  assert.ok(seen.every((k) => k === seen[0]), "every attempt must carry the same key");
});

test("a refusal is not retried", async () => {
  const seen = script([[400, { error: "name required" }]]);
  await assert.rejects(() => createApiKey(input, fast), (e: unknown) => e instanceof ApiError && e.status === 400);
  assert.equal(seen.length, 1);
});

test("after the last attempt the unknown outcome is reported, not a success", async () => {
  script([[504, { error: "backend_timeout" }]]);
  await assert.rejects(() => createApiKey(input, { ...fast, attempts: 2 }), (e: unknown) => e instanceof ApiError && e.status === 504);
});

test("two separate creates use different keys", async () => {
  const seen = script([[201, { id: "k1", key: KEY }]]);
  await createApiKey(input, fast);
  await createApiKey(input, fast);
  assert.notEqual(seen[0], seen[1]);
});
