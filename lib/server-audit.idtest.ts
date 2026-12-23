// The real audit step with a real minted token; only the network is replaced. Synthetic identities only.
import test from "node:test";
import assert from "node:assert/strict";

process.env.SENTINEL_JIT_SECRET = "synthetic-test-secret-synthetic-test-secret";
process.env.SESSION_SECRET = "synthetic-session-secret-synthetic-session";
process.env.SENTINEL_API_URL = "http://api.invalid";
type Claims = { mfa?: boolean; sat?: number; jti?: string };
const calls: Claims[] = [];
let status = 202;
let error: string | undefined;
globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
  const bearer = new Headers(init?.headers).get("authorization") ?? "";
  calls.push(JSON.parse(Buffer.from(bearer.split(".")[1], "base64url").toString()));
  return new Response(JSON.stringify(error ? { error } : { accepted: true }), { status });
}) as typeof fetch;

const now = Math.floor(Date.now() / 1000);
const session = { email: "a@example.invalid", tenantId: "t-a", role: "ADMIN", sat: now, jti: "synthetic-jti-0123456789" };
const load = () => import("./server-audit");
const start = (answer: number, source: string) => { calls.length = 0; error = undefined; status = answer; process.env.IDENTITY_SOURCE = source; };

test("an MFA-verified sign-in fails closed, and its record carries the session's sat, jti and second factor", async () => {
  const { auditOwnCredentialEvent } = await load();
  start(202, "postgres");
  assert.equal(await auditOwnCredentialEvent({ ...session, mfa: true }, "auth.login"), null);
  assert.deepEqual({ mfa: calls[0].mfa, sat: calls[0].sat, jti: calls[0].jti }, { mfa: true, sat: now, jti: session.jti });
  start(503, "postgres");
  assert.equal((await auditOwnCredentialEvent({ ...session, mfa: true }, "auth.login"))?.status, 503);
});

test("someone without a second factor is not locked out when Go refuses the mirror record with mfa_required", async () => {
  const { auditOwnCredentialEvent } = await load();
  start(403, "postgres");
  assert.equal(await auditOwnCredentialEvent({ ...session, mfa: false }, "auth.login"), null);
  assert.equal(calls.length, 1, "the record is still attempted");
});

test("without Go-owned identity there is no other record, so the same step fails closed for everyone", async () => {
  const { auditOwnCredentialEvent } = await load();
  start(403, "");
  assert.equal((await auditOwnCredentialEvent({ ...session, mfa: false }, "auth.login"))?.status, 503);
});

test("organisation mandates MFA under legacy identity: only Go's mfa_required lets an unenrolled person in to enrol", async () => {
  const { auditOwnCredentialEvent } = await load();
  start(403, ""); error = "mfa_required";
  assert.equal(await auditOwnCredentialEvent({ ...session, mfa: false }, "auth.login"), null);
  assert.equal((await auditOwnCredentialEvent({ ...session, mfa: true }, "auth.login"))?.status, 503, "not for a session that has its second factor");
  error = "module_not_permitted";
  assert.equal((await auditOwnCredentialEvent({ ...session, mfa: false }, "auth.login"))?.status, 503);
});

test("administration is refused when its record is refused, and when no session can vouch for the caller", async () => {
  const { requireServerAuditEvent } = await load();
  start(503, "postgres");
  assert.equal((await requireServerAuditEvent({ ...session, mfa: true }, "user.invited"))?.status, 503);
  start(202, "postgres");
  assert.equal((await requireServerAuditEvent({ email: session.email, tenantId: "t-a", role: "ADMIN" }, "user.invited"))?.status, 503);
  assert.equal(calls.length, 0, "no token is minted for an unvouched caller");
});
