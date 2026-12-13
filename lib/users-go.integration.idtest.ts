/**
 * BFF <-> Go identity contract, against a REAL Go API (runtime role, RLS enforced)
 * and a real Postgres. Skipped unless IDENTITY_IT_API is set, e.g.:
 *
 *   IDENTITY_IT_API=http://127.0.0.1:18080 INTERNAL_SERVICE_KEY=... \
 *   node --conditions react-server --import tsx --test lib/users-go.integration.test.ts
 *
 * Local evidence only: it proves the two halves agree on the wire format and on
 * behaviour. It is not hosted evidence.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as OTPAuth from "otpauth";

const API = process.env.IDENTITY_IT_API;
const skip = !API || !process.env.INTERNAL_SERVICE_KEY;
if (API) {
  process.env.SENTINEL_API_URL = API;
  process.env.IDENTITY_SOURCE = "postgres";
}
process.env.DEMO_ADMIN_PASSWORD ||= "x".repeat(16);
process.env.SENTINEL_JIT_SECRET ||= "j".repeat(40);
process.env.SESSION_SECRET ||= "s".repeat(40);
process.env.BOOTSTRAP_RESET_TOKEN ||= "b".repeat(40);

function codeAt(secret: string, t: number): string {
  return new OTPAuth.TOTP({ algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: t });
}

test("facade + login client against the real Go API", { skip }, async () => {
  const users = await import("./users");
  const ic = await import("./identity-client");
  const email = `bff-${Date.now()}@test.invalid`;
  const pw = "a-long-enough-password-1";

  const invited = await users.inviteUser({ email, name: "Bff Test", role: "VIEWER", tenantId: "tricognita-global" });
  assert.equal(invited.status, "invite");
  assert.equal(invited.tenantId, "tricognita-global");
  await assert.rejects(() => users.inviteUser({ email: email.toUpperCase(), name: "Dup", role: "VIEWER" }), /email_exists/);

  assert.deepEqual(await ic.verifyViaGo(email, pw), { kind: "invalid_credentials" });
  const reset = await users.adminResetPassword(invited.id, pw);
  assert.equal(reset?.status, "active");
  assert.equal(reset?.mustReset, true);

  let r = await ic.verifyViaGo(email, pw);
  assert.equal(r.kind, "ok");
  assert.equal(r.kind === "ok" && r.identity.mustReset, true);
  assert.equal(await users.resetUserPassword(email, pw + "-2"), true);
  assert.equal(await users.resetUserPassword(email, pw + "-3"), false, "forced change is one-shot");
  assert.equal(await users.changePassword(email, "wrong-password-xx", pw + "-4"), "wrong_password");
  assert.equal(await users.changePassword(email, pw + "-2", pw + "-4"), "ok");
  const sanitized = users.sanitize((await users.findByEmail(email))!);
  assert.equal("passwordHash" in sanitized, false);

  // MFA: enrol, confirm, sign in with a code, replay refused, secret never returned.
  const { mfaBegin, mfaConfirm, mfaDisable } = await import("./users-go");
  const { secret, uri } = await mfaBegin(email);
  assert.match(uri, /^otpauth:\/\/totp\/Tricognita/);
  assert.equal(await mfaConfirm(email, "000000"), "invalid_code");
  const now = Date.now();
  assert.equal(await mfaConfirm(email, codeAt(secret, now)), "ok");
  assert.deepEqual(await ic.verifyViaGo(email, pw + "-4"), { kind: "mfa_required" });
  assert.deepEqual(await ic.verifyViaGo(email, pw + "-4", "123456"), { kind: "invalid_mfa_code" });
  const next = codeAt(secret, now + 30_000);
  r = await ic.verifyViaGo(email, pw + "-4", next);
  assert.equal(r.kind, "ok");
  assert.equal(r.kind === "ok" && r.identity.mfaVerified, true);
  assert.deepEqual(await ic.verifyViaGo(email, pw + "-4", next), { kind: "invalid_mfa_code" }, "replay");
  assert.equal(await mfaDisable(email, "000000"), "invalid_code");

  await users.touchLogin(email);
  assert.ok((await users.findByEmail(email))?.lastLoginAt);
  assert.ok((await users.listUsers()).some((u) => u.email === email));

  // Role, status, plan, modules go through one transaction each.
  assert.equal((await users.updateRole(invited.id, "AUDITOR"))?.role, "AUDITOR");
  assert.deepEqual((await users.updateModules(invited.id, ["Findings"]))?.modules, ["Findings"]);
  assert.equal((await users.setStatus(invited.id, "deactivated"))?.status, "deactivated");
  assert.deepEqual(await ic.verifyViaGo(email, pw + "-4", codeAt(secret, now + 60_000)), { kind: "invalid_credentials" });
  assert.equal(await users.updateRole("no-such-id", "AUDITOR"), null);
  await assert.rejects(() => users.adminResetPassword(invited.id, pw), /account_deactivated/);
});
