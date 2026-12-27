/**
 * The session list shared with the Go API: ids, what is filed at sign-in and refresh, and that an ended session is refused.
 */
import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { startFakeUpstash, type FakeUpstash } from "./testing/fake-upstash";
import { _resetLocalRevocations, checkJtiRevocation, registerSession, revokeSessionLineage, sessionLineageId } from "./token-store";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";

mock.module("server-only", { namedExports: {} });
const auth = () => import("./auth");

let redis: FakeUpstash;
const saved = { ...process.env };
before(async () => {
  redis = await startFakeUpstash();
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: redis.url, UPSTASH_REDIS_REST_TOKEN: redis.token, SENTINEL_JIT_SECRET: "test-only-secret-minimum-32-characters", SESSION_SECRET: "test-only-secret-minimum-32-characters", SENTINEL_API_URL: "http://go.test" });
});
after(async () => { process.env = saved; await redis.close(); });
beforeEach(() => { redis.data.clear(); redis.down = false; _resetLocalRevocations(); });

const TENANT = "11111111-2222-4333-8444-555555555555";
const EMAIL = "a@example.com";

test("the id is the one the Go API computes", async () => {
  // Same input and output as TestSessions_LineageIDIsShared in api/sessions_test.go.
  assert.equal(await sessionLineageId(TENANT, EMAIL, 1766707200), "s_defcda0907d21ed2bb10b454c90e6b9e");
  assert.notEqual(await sessionLineageId(TENANT, EMAIL, 1766707201), await sessionLineageId(TENANT, EMAIL, 1766707200));
});

test("a sign-in is filed under its id and in its person's index", async () => {
  await registerSession({ tenantId: TENANT, email: EMAIL, sat: 1766707200, ip: "203.0.113.7", ua: "x".repeat(500), signedInAt: 1766707200 });
  const id = await sessionLineageId(TENANT, EMAIL, 1766707200);
  const flat = JSON.parse(redis.data.get(`sess:${id}`)!) as string[];
  const rec = Object.fromEntries(flat.flatMap((k, i) => (i % 2 ? [] : [[k, String(flat[i + 1])]])));
  assert.equal(rec.sub, EMAIL);
  assert.equal(rec.tenant, TENANT);
  assert.equal(rec.sat, "1766707200");
  assert.equal(rec.issued_at, "2025-12-26T00:00:00Z");
  assert.equal(rec.ua.length, 200);
  assert.deepEqual(JSON.parse(redis.data.get(`user:sessions:${EMAIL}`)!), [id]);
  redis.down = true;
  await assert.rejects(registerSession({ tenantId: TENANT, email: EMAIL, sat: 1, ip: "", ua: "", signedInAt: 1 }));
});

test("an ended session is refused with whatever access token it holds; another sign-in is not", async () => {
  const { signSession, verifySessionOutcome } = await auth();
  const now = Math.floor(Date.now() / 1000);
  const sign = (sat: number) => signSession(EMAIL, "VIEWER", TENANT, "", false, false, false, 0, Infinity, sat);
  const [mine, renewed, other] = [await sign(now - 60), await sign(now - 60), await sign(now - 30)];
  // As the Go API ends it: only the shared key.
  redis.data.set(`jti:rev:${await sessionLineageId(TENANT, EMAIL, now - 60)}`, "1");
  assert.equal((await verifySessionOutcome(mine)).reason, "revoked");
  assert.equal((await verifySessionOutcome(renewed)).reason, "revoked");
  assert.equal((await verifySessionOutcome(other)).session?.email, EMAIL);
});

test("signing out ends the sign-in and takes it off the list; an outage is an error", async () => {
  await registerSession({ tenantId: TENANT, email: EMAIL, sat: 5, ip: "", ua: "", signedInAt: 5 });
  await revokeSessionLineage(TENANT, EMAIL, 5);
  const id = await sessionLineageId(TENANT, EMAIL, 5);
  assert.equal(redis.data.has(`sess:${id}`), false);
  _resetLocalRevocations();
  assert.equal(await checkJtiRevocation("another-jti", id), "revoked");
  redis.down = true;
  await assert.rejects(revokeSessionLineage(TENANT, EMAIL, 6));
});

test("every signed-in role manages its own sessions, and nobody else gets in", () => {
  for (const m of ["GET", "DELETE"]) {
    for (const p of ["/api/sessions", "/api/sessions/s_1"]) {
      assert.equal(apiRequiredRoles(p, m), "any");
      for (const r of ["ADMIN", "VIEWER", "AUDITOR", "CLIENT"]) assert.equal(roleMayCallApi(r, p, m), true, `${r} ${m} ${p}`);
      assert.equal(roleMayCallApi(null, p, m), false);
    }
  }
  assert.equal(roleMayCallApi("DESIGNER", "/api/sessions", "GET"), false); // no account page, so no list
});
