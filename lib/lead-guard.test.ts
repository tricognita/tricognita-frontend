import { test } from "node:test";
import assert from "node:assert/strict";
import { validateContact, honeypotTripped, leadRateKey, HONEYPOT_FIELD } from "./lead-guard";

const good = { name: "Asha Synthetic", email: "Asha@Example.invalid", company: "Acme", message: "We run on AWS and want a demo." };

test("valid contact is accepted and the email is normalised", () => {
  const r = validateContact(good);
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.value.email, "asha@example.invalid");
});

test("missing, wrong-typed, oversized and control-character fields are rejected", () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...good, name: "" }, "invalid_name"],
    [{ ...good, name: 5 }, "invalid_name"],
    [{ ...good, name: "a\nb" }, "invalid_name"],
    [{ ...good, email: "nope" }, "invalid_email"],
    [{ ...good, email: "a b@x.com" }, "invalid_email"],
    [{ ...good, company: "" }, "invalid_company"],
    [{ ...good, company: "c".repeat(201) }, "invalid_company"],
    [{ ...good, message: "m".repeat(2001) }, "invalid_message"],
    [{ ...good, message: "nul\u0000" }, "invalid_message"],
  ];
  for (const [input, error] of cases) {
    const r = validateContact(input);
    assert.deepEqual(r, { ok: false, error }, JSON.stringify(input).slice(0, 60));
  }
  for (const bad of [null, "str", 7, [], undefined]) assert.deepEqual(validateContact(bad), { ok: false, error: "invalid_body" });
});

test("a multi-line message is allowed", () => {
  assert.ok(validateContact({ ...good, message: "line one\nline two" }).ok);
});

test("honeypot trips only on a non-empty string", () => {
  assert.equal(honeypotTripped({ ...good, [HONEYPOT_FIELD]: "http://spam" }), true);
  assert.equal(honeypotTripped({ ...good, [HONEYPOT_FIELD]: "   " }), false);
  assert.equal(honeypotTripped({ ...good }), false);
  assert.equal(honeypotTripped(null), false);
});

test("rate keys are scoped per route and per client", () => {
  assert.notEqual(leadRateKey("contact", "1.1.1.1"), leadRateKey("leads", "1.1.1.1"));
  assert.notEqual(leadRateKey("contact", "1.1.1.1"), leadRateKey("contact", "2.2.2.2"));
});
