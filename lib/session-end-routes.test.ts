/** Refresh and sign-out against the shared session list: an ended session cannot be renewed, a renewed one stays listed. */
import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { startFakeUpstash, type FakeUpstash } from "./testing/fake-upstash";

const jar = new Map<string, string>();
mock.module("server-only", { namedExports: {} });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined) }) } });
mock.module("@/lib/server-audit", { namedExports: { recordServerAuditEvent: async () => {} } });

let redis: FakeUpstash;
const saved = { ...process.env };
before(async () => {
  redis = await startFakeUpstash();
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: redis.url, UPSTASH_REDIS_REST_TOKEN: redis.token, SENTINEL_JIT_SECRET: "test-only-secret-minimum-32-characters", SESSION_SECRET: "test-only-secret-minimum-32-characters", SENTINEL_API_URL: "http://go.test" });
  delete process.env.IDENTITY_SOURCE;
});
after(async () => { process.env = saved; await redis.close(); });

const TENANT = "11111111-2222-4333-8444-555555555555";
const EMAIL = "a@example.com";
const post = () => new Request("https://app.invalid/x", { method: "POST", headers: { origin: "https://tricognita.com", "user-agent": "Firefox/130.0" } });
const refresh = async () => (await import("../app/api/auth/refresh/route")).POST(post());

let sessKey = "", revKey = "", sat = 0;
beforeEach(async () => {
  redis.data.clear();
  redis.down = false;
  const { signSession, signRefreshToken, sessionCookieName, refreshCookieName } = await import("./auth");
  const { storeRefreshToken, sessionLineageId, _resetLocalRevocations } = await import("./token-store");
  _resetLocalRevocations();
  sat = Math.floor(Date.now() / 1000) - 600;
  const token = await signRefreshToken(EMAIL, "VIEWER", TENANT, false, 0, sat, sat);
  await storeRefreshToken(token, { email: EMAIL, role: "VIEWER", tenantId: TENANT, accessJti: "", createdAt: sat, ip: "", ua: "" });
  jar.set(refreshCookieName(), token);
  jar.set(sessionCookieName(), await signSession(EMAIL, "VIEWER", TENANT, "", false, false, false, 0, Infinity, sat));
  const id = await sessionLineageId(TENANT, EMAIL, sat);
  [sessKey, revKey] = [`sess:${id}`, `jti:rev:${id}`];
});

test("a refresh keeps the session listed with its original sign-in time", async () => {
  assert.equal((await refresh()).status, 200);
  const flat = JSON.parse(redis.data.get(sessKey)!) as string[];
  assert.equal(flat[flat.indexOf("issued_at") + 1], new Date(sat * 1000).toISOString().replace(".000Z", "Z"));
});

test("a session ended from another device cannot be renewed", async () => {
  redis.data.set(revKey, "1");
  const res = await refresh();
  assert.equal(res.status, 401);
  assert.equal(((await res.json()) as { error: string }).error, "session_revoked");
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(redis.data.has(sessKey), false);
});

test("signing out ends the whole sign-in; when that cannot be saved it says so", async () => {
  await refresh();
  const { POST } = await import("../app/api/auth/logout/route");
  assert.equal((await POST(post())).status, 200);
  assert.equal(redis.data.get(revKey), "1");
  assert.equal(redis.data.has(sessKey), false);
  redis.down = true;
  assert.equal((await POST(post())).status, 503);
});
