import test from "node:test";
import assert from "node:assert/strict";
import { beginMfa, confirmMfa, disableMfa, isWellFormedCode } from "./mfa";

const reply = (status: number, body: unknown): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as typeof fetch;
const down: typeof fetch = (async () => { throw new TypeError("network"); }) as typeof fetch;

test("begin returns the secret and uri, nothing else is trusted", async () => {
  const r = await beginMfa(reply(200, { secret: "ABC", uri: "otpauth://totp/x" }));
  assert.deepEqual(r, { ok: true, value: { secret: "ABC", uri: "otpauth://totp/x" } });
  assert.deepEqual(await beginMfa(reply(200, { secret: "ABC" })), { ok: false, reason: "error" });
});

test("every failure is a named failure, never a success", async () => {
  assert.deepEqual(await confirmMfa("123456", reply(400, { error: "invalid_code" })), { ok: false, reason: "invalid_code" });
  assert.deepEqual(await confirmMfa("123456", reply(409, { error: "mfa_already_enabled" })), { ok: false, reason: "already_enabled" });
  // A missing MFA key is told apart from an outage; both are failures and neither changes anything.
  assert.deepEqual(await confirmMfa("123456", reply(503, { error: "mfa_unavailable" })), { ok: false, reason: "not_configured" });
  assert.deepEqual(await beginMfa(reply(503, { error: "mfa_unavailable" })), { ok: false, reason: "not_configured" });
  assert.deepEqual(await beginMfa(reply(503, { error: "identity_unavailable" })), { ok: false, reason: "unavailable" });
  assert.deepEqual(await beginMfa(reply(502, "not json")), { ok: false, reason: "unavailable" });
  assert.deepEqual(await confirmMfa("123456", reply(429, { error: "rate_limited" })), { ok: false, reason: "rate_limited" });
  assert.deepEqual(await confirmMfa("123456", reply(401, { error: "unauthenticated" })), { ok: false, reason: "unauthenticated" });
  assert.deepEqual(await disableMfa("123456", down), { ok: false, reason: "unavailable" });
  assert.deepEqual(await beginMfa(down), { ok: false, reason: "unavailable" });
  assert.deepEqual(await confirmMfa("123456", reply(200, { ok: true })), { ok: true, value: true });
});

test("only six digits are acceptable", () => {
  for (const ok of ["000000", "123456"]) assert.equal(isWellFormedCode(ok), true);
  for (const bad of ["", "12345", "1234567", "12345a", " 12345", "١٢٣٤٥٦"]) assert.equal(isWellFormedCode(bad), false);
});

test("a confirmed enrolment that ended an enrolment-only session says so, and only then", async () => {
  assert.deepEqual(await confirmMfa("123456", reply(200, { ok: true, reauth: true })), { ok: true, value: true, reauth: true });
  assert.deepEqual(await confirmMfa("123456", reply(200, { ok: true, reauth: false })), { ok: true, value: true });
  assert.deepEqual(await confirmMfa("123456", reply(200, {})), { ok: true, value: true });
});
