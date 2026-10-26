import { test } from "node:test";
import assert from "node:assert/strict";

process.env["DEMO_ADMIN_PASSWORD"] ||= "x".repeat(16);
process.env["SENTINEL_JIT_SECRET"] ||= "j".repeat(40);
process.env["SESSION_SECRET"] ||= "s".repeat(40);
process.env["BOOTSTRAP_RESET_TOKEN"] ||= "b".repeat(40);
process.env["SENTINEL_API_URL"] ||= "http://127.0.0.1:1";

// A sign-in in the very second after an MFA reset must be born valid: its issued-at is never earlier than the
// reset (which Go rounds up to a whole second), so the reset does not void the session it just allowed.
test("signSession and signRefreshToken never issue earlier than the reset", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);

  const future = now + 1;
  const s1 = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t", "", false, false, false, future), "", false);
  assert.equal(s1?.iat, future);
  const plain = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t"), "", false);
  assert.ok(plain && plain.iat >= now && plain.iat <= now + 1, "no reset on record: issued now");
  const old = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t", "", false, false, false, now - 3600), "", false);
  assert.ok(old && old.iat >= now, "a reset in the past does not backdate or postdate the session");

  const r1 = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, future));
  assert.equal(r1?.iat, future);
  const r0 = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t"));
  assert.ok(r0 && r0.iat >= now && r0.iat <= now + 1);
});

test("an enrolment-only claim is signed into the session and absent otherwise", async () => {
  const auth = await import("./auth");
  const on = await auth.verifySession(await auth.signSession("a@x.test", "ADMIN", "t", "", false, false, true), "", false);
  assert.equal(on?.mfaEnrol, true);
  assert.equal(on?.mfa, undefined);
  const off = await auth.verifySession(await auth.signSession("a@x.test", "ADMIN", "t", "", false, true, false), "", false);
  assert.equal(off?.mfaEnrol, undefined);
  assert.equal(off?.mfa, true);
});
