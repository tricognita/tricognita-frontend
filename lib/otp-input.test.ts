import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOtpInput, isSubmittableCode } from "./otp-input";

test("typed and pasted codes are accepted, with the usual separators removed", () => {
  assert.deepEqual(normalizeOtpInput("123456"), { ok: true, value: "123456" });
  assert.deepEqual(normalizeOtpInput("123 456"), { ok: true, value: "123456" });
  assert.deepEqual(normalizeOtpInput(" 123-456 "), { ok: true, value: "123456" });
  assert.deepEqual(normalizeOtpInput("123 456"), { ok: true, value: "123456" });
  assert.deepEqual(normalizeOtpInput("12"), { ok: true, value: "12" });
  assert.deepEqual(normalizeOtpInput(""), { ok: true, value: "" });
});

test("more than six digits are cut to six (a paste with a trailing digit)", () => {
  assert.deepEqual(normalizeOtpInput("1234567"), { ok: true, value: "123456" });
});

test("a pasted setup key, password or other text is refused as a whole, never mined for digits", () => {
  for (const bad of ["JBSWY3DPEHPK3PXP", "k1:AbCd2345==", "abc123", "12345a", "otpauth://totp/x", "١٢٣٤٥٦", "12.3456"]) {
    assert.deepEqual(normalizeOtpInput(bad), { ok: false, reason: "not_digits" }, bad);
  }
});

test("only exactly six ASCII digits can be submitted", () => {
  assert.equal(isSubmittableCode("123456"), true);
  for (const bad of ["", "12345", "1234567", "12345a", "123 456", "١٢٣٤٥٦"]) assert.equal(isSubmittableCode(bad), false, bad);
});
