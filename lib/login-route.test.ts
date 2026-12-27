// Route-handler tests for POST /api/auth/login, focused on the RC-3 recovery-code path. The real handler runs; the Go identity
// client, limiter, session signing, token store and audit/telemetry sinks are replaced. Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

type R = { kind: string; identity?: Record<string, unknown> };
const st = {
  result: { kind: "ok" } as R,
  verifyArgs: [] as unknown[][],
  failures: [] as string[],
  cleared: [] as string[],
  audits: [] as string[],
  auditSessions: [] as Array<Record<string, unknown>>,
  auditRefuses: false,
  stored: 0,
};
const identity = { email: "u@a.test", role: "VIEWER", tenantId: "t-a", name: "U", mustReset: false, mfaEnabled: true, mfaVerified: true, mfaEnrolRequired: false, sessionsValidAfter: 0 };
mock.module("@/lib/identity-client", { namedExports: {
  verifyViaGo: async (...a: unknown[]) => { st.verifyArgs.push(a); return st.result.kind === "ok" ? { kind: "ok", identity } : st.result; },
  isIdentityServiceUnavailable: () => false,
} });
mock.module("@/lib/rate-limit", { namedExports: {
  checkLimit: async () => ({ allowed: true, retryAfterSeconds: 0 }),
  recordFailure: async (k: string) => { st.failures.push(k); },
  clearOnSuccess: async (k: string) => { st.cleared.push(k); },
} });
mock.module("@/lib/auth", { namedExports: {
  verifySession: async () => ({ sat: 1700000000, jti: "jti-of-the-new-session" }),
  signSession: async () => "ACCESS", signRefreshToken: async () => "REFRESH",
  sessionCookieName: () => "session", sessionCookieOptions: () => "Path=/; HttpOnly", refreshCookieName: () => "refresh", refreshCookieOptions: () => "Path=/api/auth; HttpOnly",
} });
mock.module("@/lib/users", { namedExports: { verifyPassword: async () => null, touchLogin: async () => {} } });
mock.module("@/lib/mfa", { namedExports: { verifyMFAToken: () => false } });
mock.module("@/lib/datasets", { namedExports: { recordEvent: async () => {} } });
mock.module("@/lib/token-store", { namedExports: { storeRefreshToken: async () => { st.stored++; }, recordSecurityEvent: async () => {}, revocationFailClosed: () => false } });
mock.module("@/lib/server-audit", { namedExports: {
  auditOwnCredentialEvent: async (s: Record<string, unknown>, a: string) => {
    st.audits.push(a); st.auditSessions.push(s);
    return st.auditRefuses ? Response.json({ error: "audit_unavailable" }, { status: 503 }) : null;
  },
} });

const login = async (body: unknown) => (await import("../app/api/auth/login/route")).POST(new Request("http://localhost/api/auth/login", {
  method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" }, body: JSON.stringify(body),
}));
const base = { email: "U@A.test", password: "correct horse battery" };
const reset = (r: R = { kind: "ok" }) => { st.result = r; st.verifyArgs = []; st.failures = []; st.cleared = []; st.audits = []; st.auditSessions = []; st.auditRefuses = false; st.stored = 0; process.env.IDENTITY_SOURCE = "postgres"; };

test("a recovery code is forwarded to the Go API alone (no authenticator code), trimmed to 32 characters", async () => {
  reset();
  const r = await login({ ...base, recoveryCode: "ABCD-EFGH-JKLM" + "X".repeat(40) });
  assert.equal(r.status, 200);
  const [email, , mfa, rec] = st.verifyArgs[0] as [string, string, unknown, string];
  assert.equal(email, "u@a.test"); assert.equal(mfa, undefined); assert.equal(rec.length, 32);
});

test("success with a recovery code: 200, three Set-Cookie headers, no secret or code material in the body, audited, counters cleared", async () => {
  reset();
  const r = await login({ ...base, recoveryCode: "ABCD-EFGH-JKLM" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.getSetCookie().length, 3);
  const text = JSON.stringify(await r.json());
  assert.ok(!/ABCD|recovery|secret|ACCESS|REFRESH/i.test(text), text);
  assert.deepEqual(st.audits, ["auth.login"]);
  assert.ok(st.cleared.includes("email:u@a.test"));
});

test("a wrong code is 401 invalid_mfa_code and counts against both the address and the account; no cookies", async () => {
  reset({ kind: "invalid_mfa_code" });
  const r = await login({ ...base, recoveryCode: "WRONG-WRONG" });
  assert.equal(r.status, 401); assert.equal((await r.json()).error, "invalid_mfa_code");
  assert.equal(r.headers.getSetCookie().length, 0);
  assert.equal(st.failures.length, 2); assert.deepEqual(st.audits, []);
});

test("recovery locked: 429 with Retry-After 900 and a plain-language message; no cookies", async () => {
  reset({ kind: "recovery_locked" });
  const r = await login({ ...base, recoveryCode: "ABCD-EFGH-JKLM" });
  assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "900");
  const j = await r.json();
  assert.equal(j.error, "recovery_locked"); assert.match(j.message, /15 minutes/);
  assert.equal(r.headers.getSetCookie().length, 0);
});

test("an organisation that requires single sign-on: 403 sso_required, no session, not counted as a guess", async () => {
  reset({ kind: "sso_required" });
  const r = await login(base);
  assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: "sso_required" });
  assert.equal(r.headers.getSetCookie().length, 0);
  assert.deepEqual(st.failures, []); assert.deepEqual(st.audits, []);
});

test("password only for an MFA user: 200 mfa_required, no session", async () => {
  reset({ kind: "mfa_required" });
  const r = await login(base);
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, mfa_required: true });
  assert.equal(r.headers.getSetCookie().length, 0);
});

test("the snake_case field recovery_code is not accepted (unknown_fields), and nothing reaches the API", async () => {
  reset();
  const r = await login({ ...base, recovery_code: "ABCD-EFGH-JKLM" });
  assert.equal(r.status, 400); assert.equal((await r.json()).error, "unknown_fields");
  assert.equal(st.verifyArgs.length, 0);
});

test("a non-string recovery code is ignored, not forwarded", async () => {
  reset();
  await login({ ...base, recoveryCode: { a: 1 } });
  assert.equal((st.verifyArgs[0] as unknown[])[3], undefined);
});

test("the sign-in record speaks for the new session (its own sat, jti and second factor)", async () => {
  reset();
  assert.equal((await login({ ...base, mfaCode: "123456" })).status, 200);
  const { sat, jti, mfa } = st.auditSessions[0];
  assert.deepEqual({ sat, jti, mfa }, { sat: 1700000000, jti: "jti-of-the-new-session", mfa: true });
});

test("no record, no session: a refused audit step is 503 with no cookies and no stored refresh token", async () => {
  reset(); st.auditRefuses = true;
  const r = await login({ ...base, mfaCode: "123456" });
  assert.equal(r.status, 503);
  assert.equal(r.headers.getSetCookie().length, 0);
  assert.equal(st.stored, 0);
});

test("a suspended organisation is 403 tenant_suspended with the plain message: no session, no failure counted", async () => {
  reset({ kind: "tenant_suspended" });
  const r = await login(base);
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: "tenant_suspended", message: "This organisation's access is suspended. Contact your administrator or Tricognita support." });
  assert.equal(r.headers.getSetCookie().length, 0);
  assert.deepEqual([st.failures, st.audits, st.stored], [[], [], 0]);
});

test("a wrong password for that organisation stays 401 invalid_credentials", async () => {
  reset({ kind: "invalid_credentials" });
  const r = await login(base);
  assert.equal(r.status, 401); assert.deepEqual(await r.json(), { error: "invalid_credentials" });
});
