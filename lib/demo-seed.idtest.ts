/**
 * The legacy store's demo administrator: opt-in, non-production only, create-only.
 * Run: node --conditions react-server --import tsx --test lib/demo-seed.idtest.ts
 */
import { freshImport } from "./test-fresh-module";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startFakeUpstash, type FakeUpstash } from "./testing/fake-upstash";

const env = process.env as Record<string, string | undefined>;
const KEY = "tricognita:users:v7";
const ADMIN = "demo-admin@test.invalid";
let fake: FakeUpstash;
let n = 0;

before(async () => {
  fake = await startFakeUpstash();
  env.UPSTASH_REDIS_REST_URL = fake.url;
  env.UPSTASH_REDIS_REST_TOKEN = fake.token;
  env.DEMO_ADMIN_EMAIL = ADMIN;
  env.SESSION_SECRET = "x".repeat(40);
  env.SENTINEL_JIT_SECRET = "y".repeat(40);
  env.SENTINEL_API_URL = "http://127.0.0.1:1";
});
after(async () => { await fake.close(); });

async function instance(over: Record<string, string | undefined>) {
  n++;
  for (const k of ["DEMO_SEED_ENABLED", "VERCEL_ENV", "IDENTITY_SOURCE", "DEMO_ADMIN_PASSWORD"]) delete env[k];
  env.NODE_ENV = "development";
  for (const [k, v] of Object.entries(over)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return freshImport<typeof import("./users")>("users", "demoseed", n);
}
const stored = () => (JSON.parse(fake.data.get(KEY) ?? "[]") as Array<{ email: string }>);
const PW1 = "first-demo-password-1";
const PW2 = "second-demo-password-2";

test("demoSeedAllowed: only an explicit opt-in outside production and outside postgres identity", async () => {
  const u = await instance({});
  assert.equal(u.demoSeedAllowed({}), false, "no opt-in");
  assert.equal(u.demoSeedAllowed({ DEMO_SEED_ENABLED: "1" }), false, "only the exact string true");
  assert.equal(u.demoSeedAllowed({ DEMO_SEED_ENABLED: "true" }), true, "dev opt-in");
  assert.equal(u.demoSeedAllowed({ DEMO_SEED_ENABLED: "true", NODE_ENV: "production" }), false);
  assert.equal(u.demoSeedAllowed({ DEMO_SEED_ENABLED: "true", VERCEL_ENV: "production" }), false);
  assert.equal(u.demoSeedAllowed({ DEMO_SEED_ENABLED: "true", VERCEL_ENV: "preview" }), true);
  assert.equal(u.demoSeedAllowed({ DEMO_SEED_ENABLED: "true", IDENTITY_SOURCE: "postgres" }), false);
});

test("no opt-in: nothing is created even with DEMO_ADMIN_PASSWORD set", async () => {
  fake.data.clear();
  const u = await instance({ DEMO_ADMIN_PASSWORD: PW1 });
  assert.deepEqual(await u.listUsers(), []);
  assert.equal(stored().length, 0);
});

test("production never seeds, opt-in or not", async () => {
  fake.data.clear();
  const u = await instance({ DEMO_SEED_ENABLED: "true", DEMO_ADMIN_PASSWORD: PW1, NODE_ENV: "production" });
  assert.deepEqual(await u.listUsers(), []);
  const v = await instance({ DEMO_SEED_ENABLED: "true", DEMO_ADMIN_PASSWORD: PW1, VERCEL_ENV: "production" });
  assert.deepEqual(await v.listUsers(), []);
  assert.equal(stored().length, 0);
});

test("IDENTITY_SOURCE=postgres never runs the legacy seed", async () => {
  fake.data.clear();
  const u = await instance({ DEMO_SEED_ENABLED: "true", DEMO_ADMIN_PASSWORD: PW1, IDENTITY_SOURCE: "postgres" });
  assert.equal(u.demoSeedAllowed(), false);
  assert.equal(stored().length, 0);
});

test("dev opt-in creates the demo admin once, and never overwrites an existing account's password", async () => {
  fake.data.clear();
  const a = await instance({ DEMO_SEED_ENABLED: "true", DEMO_ADMIN_PASSWORD: PW1 });
  assert.ok((await a.listUsers()).some((x) => x.email === ADMIN));
  assert.ok(await a.verifyPassword(ADMIN, PW1), "seeded with the opt-in password");
  // a later cold start with a DIFFERENT env password, account still mustReset=true: the old code re-synced it
  const b = await instance({ DEMO_SEED_ENABLED: "true", DEMO_ADMIN_PASSWORD: PW2 });
  await b.listUsers();
  assert.ok(await b.verifyPassword(ADMIN, PW1), "existing password unchanged");
  assert.equal(await b.verifyPassword(ADMIN, PW2), null, "the env password did not replace it");
  assert.equal(stored().filter((x) => x.email === ADMIN).length, 1);
});

test("a too-short opt-in password seeds nothing", async () => {
  fake.data.clear();
  const u = await instance({ DEMO_SEED_ENABLED: "true", DEMO_ADMIN_PASSWORD: "short" });
  assert.deepEqual(await u.listUsers(), []);
});

test("the static-token reset function is gone from the legacy store", async () => {
  const u = await instance({});
  assert.equal("forceUpdatePassword" in u, false);
});
