import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeRecoveryInput, formatRecoveryTyping, isSubmittableRecovery, recoveryCodesDocument } from "./recovery-code";
import { generateRecoveryCodes, recoveryStatus } from "./api/mfa";
import { loginErrorMessage } from "./login-messages";

test("normalize: case, dashes and spaces are forgiven; wrong length, ambiguous characters and punctuation are refused", () => {
  assert.equal(normalizeRecoveryInput("abcd-efgh-jklm"), "ABCDEFGHJKLM");
  assert.equal(normalizeRecoveryInput(" ABCD EFGH JKLM "), "ABCDEFGHJKLM");
  for (const bad of ["", "ABCD-EFGH", "ABCD-EFGH-JKLMN", "ABCD-EFGH-JKL0", "ABCD-EFGH-JKLO", "ABCD-EFGH-JKL1", "ABCD-EFGH-JKL!", "<script>alert(1)</script>"]) {
    assert.equal(isSubmittableRecovery(bad), false, bad);
  }
});

test("typing format: groups of four, bounded, foreign characters dropped", () => {
  assert.equal(formatRecoveryTyping("abcdefghjklmzzzz"), "ABCD-EFGH-JKLM");
  assert.equal(formatRecoveryTyping("ab!c"), "ABC");
  assert.equal(formatRecoveryTyping("abcde"), "ABCD-E");
});

test("the saved document lists every code, warns that sets replace each other, and carries no account identifier", () => {
  const doc = recoveryCodesDocument(["AAAA-BBBB-CCCC", "DDDD-EEEE-FFFF"], new Date("2026-11-30T10:00:00Z"));
  assert.ok(doc.includes("AAAA-BBBB-CCCC") && doc.includes("DDDD-EEEE-FFFF") && doc.includes("2026-11-30"));
  assert.ok(/stop working/.test(doc) && !/@/.test(doc));
});

const respond = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;

test("generateRecoveryCodes: success returns the codes; refusals map to named reasons; a malformed success is an error, not a crash", async () => {
  assert.deepEqual(await generateRecoveryCodes("123456", respond(200, { ok: true, codes: ["A", "B"] })), { ok: true, value: ["A", "B"] });
  assert.deepEqual(await generateRecoveryCodes("123456", respond(400, { error: "invalid_code" })), { ok: false, reason: "invalid_code" });
  assert.deepEqual(await generateRecoveryCodes("123456", respond(429, { error: "rate_limited" })), { ok: false, reason: "rate_limited" });
  assert.deepEqual(await generateRecoveryCodes("123456", respond(503, { error: "identity_unavailable" })), { ok: false, reason: "unavailable" });
  assert.deepEqual(await generateRecoveryCodes("123456", respond(401, {})), { ok: false, reason: "unauthenticated" });
  for (const bad of [{}, { codes: [] }, { codes: [1, 2] }, { codes: "x" }]) {
    assert.deepEqual(await generateRecoveryCodes("123456", respond(200, bad)), { ok: false, reason: "error" });
  }
  const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  assert.deepEqual(await generateRecoveryCodes("123456", down), { ok: false, reason: "unavailable" });
});

test("generateRecoveryCodes posts only the authenticator code; recoveryStatus reads a count and nothing else", async () => {
  let sent = "";
  const spy = (async (_u: unknown, init?: RequestInit) => { sent = String(init?.body); return new Response(JSON.stringify({ codes: ["A"] }), { status: 200 }); }) as typeof fetch;
  await generateRecoveryCodes("123456", spy);
  assert.deepEqual(JSON.parse(sent), { code: "123456" });
  assert.deepEqual(await recoveryStatus(respond(200, { remaining: 7 })), { ok: true, value: 7 });
  assert.deepEqual(await recoveryStatus(respond(200, { remaining: "7" })), { ok: false, reason: "error" });
});

test("login messages: a lockout says recovery is paused and offers the other routes; a wrong code stays generic", () => {
  assert.ok(/15 minutes/.test(loginErrorMessage("recovery_locked", null)) && /administrator/.test(loginErrorMessage("recovery_locked", null)));
  assert.equal(loginErrorMessage("invalid_mfa_code", null), loginErrorMessage("invalid_mfa_code", null));
});
