/**
 * Characterization of the CURRENT production identity store (lib/users.ts on
 * Upstash Redis), run against a real HTTP fake of Upstash. Every test here
 * states a defect that exists today and passes by observing it. When the
 * store is replaced these are inverted into the regression suite for the
 * successor; they are evidence for the identity-store decision, not a
 * statement that the behaviour is acceptable.
 *
 * Run: node --conditions react-server --import tsx --test lib/users.redis-characterization.idtest.ts
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startFakeUpstash, type FakeUpstash } from "./testing/fake-upstash";

let fake: FakeUpstash;
const KEY = "tricognita:users:v7";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  fake = await startFakeUpstash();
  process.env.UPSTASH_REDIS_REST_URL = fake.url;
  process.env.UPSTASH_REDIS_REST_TOKEN = fake.token;
  process.env.DEMO_ADMIN_PASSWORD = "bootstrap-password-for-tests-only";
  process.env.DEMO_ADMIN_EMAIL = "admin@test.invalid";
  process.env.BOOTSTRAP_RESET_TOKEN = "z".repeat(40);
  process.env.SENTINEL_API_URL = "http://127.0.0.1:1";
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.SENTINEL_JIT_SECRET = "y".repeat(40);
  (process.env as Record<string, string>).NODE_ENV = "production";
});
after(async () => { await fake.close(); });

/** A fresh, independent module instance = a separate serverless instance with its own lock and flags. */
let n = 0;
async function instance() {
  n++;
  return (await import(`./users?instance=${n}`)) as typeof import("./users");
}
const stored = () => JSON.parse(fake.data.get(KEY) ?? "[]") as Array<{ email: string; role: string; status: string; mfaSecret: string | null }>;

test("D1 lost update: two instances inviting at once drop one invite", async () => {
  fake.data.clear(); fake.latencyMs = 0;
  const a = await instance(); const b = await instance();
  await a.listUsers();                       // seed the admin
  fake.latencyMs = 40;                       // widen the read-modify-write window
  const results = await Promise.allSettled([
    a.inviteUser({ email: "one@test.invalid", name: "One", role: "VIEWER" }),
    b.inviteUser({ email: "two@test.invalid", name: "Two", role: "VIEWER" }),
  ]);
  fake.latencyMs = 0;
  assert.equal(results.every((r) => r.status === "fulfilled"), true, "both calls report success");
  const emails = stored().map((u) => u.email);
  const survived = ["one@test.invalid", "two@test.invalid"].filter((e) => emails.includes(e)).length;
  assert.equal(survived, 1, "only one of the two acknowledged invites persisted");
});

test("D2 a login touch rewrites the whole blob and undoes a concurrent deactivation", async () => {
  fake.data.clear(); fake.latencyMs = 0;
  const a = await instance(); const b = await instance();
  const u = await a.inviteUser({ email: "victim@test.invalid", name: "V", role: "VIEWER" });
  await a.forceUpdatePassword("victim@test.invalid", "a-long-enough-password");   // active
  fake.latencyMs = 40;
  await Promise.all([
    b.setStatus(u.id, "deactivated"),        // admin deactivates the account
    (async () => { await sleep(10); await a.touchLogin("victim@test.invalid"); })(), // a login on another instance reads the old row, writes it back last
  ]);
  fake.latencyMs = 0;
  const after = stored().find((x) => x.email === "victim@test.invalid")!;
  assert.equal(after.status, "active", "the deactivation was silently reverted");
});

test("D3 a transient Redis read failure on cold start makes the seed overwrite every user", async () => {
  fake.data.clear(); fake.latencyMs = 0;
  const a = await instance();
  await a.inviteUser({ email: "keep1@test.invalid", name: "K1", role: "VIEWER" });
  await a.inviteUser({ email: "keep2@test.invalid", name: "K2", role: "ANALYST" as never });
  assert.ok(stored().length >= 3);
  const cold = await instance();             // new serverless instance
  fake.failNext = 1;                         // exactly one failed GET, then Redis is healthy
  await cold.listUsers();                    // seed: GET fails -> [] -> push admin -> SET succeeds
  const emails = stored().map((x) => x.email);
  assert.equal(emails.includes("keep1@test.invalid"), false, "existing users were erased");
  assert.equal(emails.length, 1);
});

test("D4 a Redis write failure is reported as success and is invisible to other instances", async () => {
  fake.data.clear(); fake.latencyMs = 0;
  const a = await instance(); const b = await instance();
  await a.listUsers();
  fake.down = true;
  const invited = await a.inviteUser({ email: "ghost@test.invalid", name: "G", role: "VIEWER" }); // resolves
  fake.down = false;
  assert.equal(invited.email, "ghost@test.invalid");
  assert.equal(stored().some((x) => x.email === "ghost@test.invalid"), false, "never reached Redis");
  assert.equal((await b.findByEmail("ghost@test.invalid")), null, "other instances never see it");
});

test("D5 MFA secrets are stored in the clear", async () => {
  fake.data.clear(); fake.latencyMs = 0;
  const a = await instance();
  await a.inviteUser({ email: "mfa@test.invalid", name: "M", role: "VIEWER" });
  await a.enableMFA("mfa@test.invalid", "JBSWY3DPEHPK3PXP");
  assert.equal(stored().find((x) => x.email === "mfa@test.invalid")!.mfaSecret, "JBSWY3DPEHPK3PXP");
});
