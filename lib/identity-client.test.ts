import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

// lib/identity-client imports Next's `server-only` guard; neutralise it for this file only (as lib/jit-token-sat.test.ts).
const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;

// Synthetic values only.
process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);
process.env.BOOTSTRAP_RESET_TOKEN ??= "b".repeat(32);
process.env.SENTINEL_API_URL ??= "http://127.0.0.1:1";
process.env.DEMO_ADMIN_PASSWORD ??= "d".repeat(16);
process.env.INTERNAL_SERVICE_KEY = "synthetic-internal-key-for-tests";

const ic = nodeRequire("./lib/identity-client.ts") as typeof import("./identity-client");

const realFetch = globalThis.fetch;
function answer(status: number, body: unknown = {}) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as typeof fetch;
}
beforeEach(() => { globalThis.fetch = realFetch; });
afterEach(() => { globalThis.fetch = realFetch; });

// Regression: a Go 429/5xx during sign-in made /api/auth/login answer 500 internal_error (E2E run 2, 2026-11-09).
test("verify: 429 and every 5xx are 'identity unavailable' (retryable), carrying the upstream status for logs", async () => {
  for (const status of [429, 500, 502, 503, 504]) {
    answer(status, { error: "x" });
    await assert.rejects(ic.verifyViaGo("a@x.test", "pw"), (e) => ic.isIdentityServiceUnavailable(e) && e.upstreamStatus === status, String(status));
  }
});

test("verify: a transport failure or timeout is 'identity unavailable', not an internal error", async () => {
  globalThis.fetch = (async () => { throw new DOMException("timed out", "TimeoutError"); }) as typeof fetch;
  await assert.rejects(ic.verifyViaGo("a@x.test", "pw"), (e) => ic.isIdentityServiceUnavailable(e) && e.upstreamStatus === 0);
  globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  await assert.rejects(ic.verifyViaGo("a@x.test", "pw"), (e) => ic.isIdentityServiceUnavailable(e));
});

test("verify: wrong credentials stay a refusal, and an unexpected 4xx stays an internal error (not masked as an outage)", async () => {
  answer(401, { error: "invalid_credentials" });
  assert.deepEqual(await ic.verifyViaGo("a@x.test", "pw"), { kind: "invalid_credentials" });
  answer(401, { error: "invalid_mfa_code" });
  assert.deepEqual(await ic.verifyViaGo("a@x.test", "pw", "123456"), { kind: "invalid_mfa_code" });
  answer(400, { error: "bad_request" });
  await assert.rejects(ic.verifyViaGo("a@x.test", "pw"), (e) => e instanceof Error && !ic.isIdentityServiceUnavailable(e));
});

test("profile: 404 is 'no such active account'; 429/5xx/transport failure are 'identity unavailable'", async () => {
  answer(404, { error: "not_found" });
  assert.equal(await ic.getProfileViaGo("a@x.test"), null);
  for (const status of [429, 503]) {
    answer(status);
    await assert.rejects(ic.getProfileViaGo("a@x.test"), (e) => ic.isIdentityServiceUnavailable(e), String(status));
  }
  globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  await assert.rejects(ic.getProfileViaGo("a@x.test"), (e) => ic.isIdentityServiceUnavailable(e));
});

// Diagnosability for /api/auth/me 503s (2026-11-12: one unexplained 503, logs expired before it could be traced).
async function categoryOf(run: () => Promise<unknown>): Promise<string> {
  try { await run(); } catch (e) { return ic.identityFailureCategory(e); }
  return "no-error";
}

test("failure category: Go 5xx/429 carry their status", async () => {
  for (const status of [429, 500, 503]) {
    answer(status);
    assert.equal(await categoryOf(() => ic.getProfileViaGo("a@x.test")), `upstream_${status}`);
  }
});

test("failure category: a timeout is told apart from other transport failures", async () => {
  globalThis.fetch = (async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }) as typeof fetch;
  assert.equal(await categoryOf(() => ic.getProfileViaGo("a@x.test")), "timeout");
  globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  assert.equal(await categoryOf(() => ic.getProfileViaGo("a@x.test")), "network");
});

test("failure category: anything that is not identity unavailability is 'internal', never a status guess", () => {
  assert.equal(ic.identityFailureCategory(new Error("INTERNAL_SERVICE_KEY not configured")), "internal");
  assert.equal(ic.identityFailureCategory("not even an error"), "internal");
});

test("verify with a recovery code: sends recovery_code (never alongside mfa_code); wrong code looks like a wrong authenticator code; lockout is distinct", async () => {
  let sent: Record<string, unknown> = {};
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ error: "invalid_recovery_code" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  assert.deepEqual(await ic.verifyViaGo("a@x.test", "pw", undefined, "ABCD-EFGH-JKLM"), { kind: "invalid_mfa_code" });
  assert.deepEqual(sent, { email: "a@x.test", password: "pw", recovery_code: "ABCD-EFGH-JKLM" });
  await ic.verifyViaGo("a@x.test", "pw", "123456", "ABCD-EFGH-JKLM").catch(() => {});
  assert.equal("recovery_code" in sent, false, "an authenticator code takes precedence; both are never forwarded");
  answer(429, { error: "recovery_locked" });
  assert.deepEqual(await ic.verifyViaGo("a@x.test", "pw", undefined, "ABCD-EFGH-JKLM"), { kind: "recovery_locked" });
});

test("403 sso_required is its own answer; any other 403 still throws", async () => {
  answer(403, { error: "sso_required" });
  assert.deepEqual(await ic.verifyViaGo("a@x.test", "pw"), { kind: "sso_required" });
  answer(403, { error: "forbidden" });
  await assert.rejects(ic.verifyViaGo("a@x.test", "pw"));
});

test("verify: a suspended organisation is its own answer; any other 403 stays an internal error", async () => {
  answer(403, { error: "tenant_suspended" });
  assert.deepEqual(await ic.verifyViaGo("a@x.test", "pw"), { kind: "tenant_suspended" });
  answer(403, { error: "sso_required" });
  assert.deepEqual(await ic.verifyViaGo("a@x.test", "pw"), { kind: "sso_required" });
  answer(403, { error: "forbidden" });
  await assert.rejects(ic.verifyViaGo("a@x.test", "pw"));
});
