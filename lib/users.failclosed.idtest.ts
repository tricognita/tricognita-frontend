/**
 * Legacy store fail-closed policy (real @upstash/redis client against a local HTTP fake).
 * Run: node --conditions react-server --import tsx --test lib/users.failclosed.idtest.ts
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { freshImport } from "./test-fresh-module";
import { startFakeUpstash, type FakeUpstash } from "./testing/fake-upstash";

let fake: FakeUpstash;
const KEY = "tricognita:users:v7";
const env = process.env as Record<string, string | undefined>;

before(async () => {
  fake = await startFakeUpstash();
  env.DEMO_ADMIN_PASSWORD = "bootstrap-password-for-tests-only";
  env.DEMO_ADMIN_EMAIL = "admin@test.invalid";
  env.SENTINEL_API_URL = "http://127.0.0.1:1";
  env.SESSION_SECRET = "x".repeat(40);
  env.SENTINEL_JIT_SECRET = "y".repeat(40);
  delete env.IDENTITY_SOURCE;
});
after(async () => { await fake.close(); });

let n = 0;
async function instance(redis: boolean, nodeEnv: string) {
  n++;
  env.NODE_ENV = nodeEnv;
  if (redis) { env.UPSTASH_REDIS_REST_URL = fake.url; env.UPSTASH_REDIS_REST_TOKEN = fake.token; }
  else { delete env.UPSTASH_REDIS_REST_URL; delete env.UPSTASH_REDIS_REST_TOKEN; delete env.KV_REST_API_URL; delete env.KV_REST_API_TOKEN; }
  return freshImport<typeof import("./users")>("users", "failclosed", n);
}
const isStoreErr = (e: unknown) => (e as Error).name === "UserStoreUnavailableError";

test("Redis read failure throws and never reseeds over real data (was: silent [] + overwrite)", async () => {
  fake.data.clear(); fake.down = false;
  const a = await instance(true, "production");
  await a.inviteUser({ email: "keep@test.invalid", name: "Keep", role: "VIEWER" });
  const before = fake.data.get(KEY);
  const cold = await instance(true, "production");
  fake.failNext = 1;
  await assert.rejects(() => cold.listUsers(), isStoreErr);
  assert.equal(fake.data.get(KEY), before, "stored users untouched");
});

test("Redis write failure throws instead of reporting success", async () => {
  fake.data.clear(); fake.down = false;
  const a = await instance(true, "production");
  await a.listUsers();
  fake.down = true;
  await assert.rejects(() => a.inviteUser({ email: "ghost@test.invalid", name: "Ghost", role: "VIEWER" }), isStoreErr);
  fake.down = false;
  assert.equal((JSON.parse(fake.data.get(KEY) ?? "[]") as Array<{ email: string }>).some((u) => u.email === "ghost@test.invalid"), false);
});

test("Redis outage: no memory fallback for reads either", async () => {
  fake.data.clear(); fake.down = false;
  const a = await instance(true, "production");
  await a.listUsers();
  fake.down = true;
  await assert.rejects(() => a.findByEmail("admin@test.invalid"), isStoreErr);
  fake.down = false;
});

test("production without Redis fails closed (no in-memory user table)", async () => {
  const a = await instance(false, "production");
  await assert.rejects(() => a.listUsers(), isStoreErr);
});

test("in-memory is allowed only with no Redis and not production", async () => {
  env.USERS_STORE = "memory"; // keep the test off the .data/ file store
  env.DEMO_SEED_ENABLED = "true"; // the demo admin exists only on the explicit non-production opt-in
  try {
    const b = await instance(false, "test");
    const list = await b.listUsers();
    assert.ok(list.some((u) => u.email === "admin@test.invalid"));
  } finally { delete env.USERS_STORE; delete env.DEMO_SEED_ENABLED; }
});
