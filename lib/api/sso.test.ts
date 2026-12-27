import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { parseRoleMapping, parseSsoConfig, ssoSaveError, ssoPayload } from "./sso";
import { ssoErrorMessage } from "@/lib/login-messages";
import { resetSsoLink } from "./admin";

const wire = {
  configured: true, enabled: true, issuer: "https://idp.test", client_id: "cid", client_secret_set: true, allowed_domains: ["example.com"],
  group_claim: "groups", role_mapping: { "CN=Admins,DC=x": "ADMIN" }, trust_idp_mfa: false, allow_unverified_email: true, redirect_uri: "https://app.test/cb", organisation: "acme",
};

test("a stored configuration becomes form values, never carrying a secret", () => {
  assert.deepEqual(parseSsoConfig(wire), {
    configured: true, redirectUri: "https://app.test/cb", organisationName: "acme",
    form: {
      issuer: "https://idp.test", clientId: "cid", clientSecret: "", domains: "example.com", groupClaim: "groups",
      roleMapping: "CN=Admins,DC=x = ADMIN", trustIdpMfa: false, allowUnverifiedEmail: true, enabled: true,
    },
    secretStored: true, ssoOnly: false, ssoOnlyReady: false, adminPasswordsUntil: null,
  });
});

test("not configured yet: empty form; anything else is refused", () => {
  const c = parseSsoConfig({ configured: false, redirect_uri: "https://app.test/cb" });
  assert.equal(c.configured, false);
  assert.equal(c.secretStored, false);
  assert.equal(c.form.issuer, "");
  for (const bad of [null, {}, "x", { configured: true }]) assert.throws(() => parseSsoConfig(bad));
});

test("role mapping splits on the last equals sign and refuses unknown roles", () => {
  assert.deepEqual(parseRoleMapping("CN=Ops,DC=x = secops\n\n viewers=VIEWER "), { "CN=Ops,DC=x": "SECOPS", viewers: "VIEWER" });
  for (const bad of ["admins", "=ADMIN", "a=OWNER"]) assert.equal(parseRoleMapping(bad), null);
});

test("the secret is sent only when one was typed", () => {
  const form = parseSsoConfig(wire).form;
  const p = ssoPayload({ ...form, domains: "Example.com, b.test\n" }, parseRoleMapping(form.roleMapping)!);
  assert.equal("client_secret" in p, false);
  assert.deepEqual(p.allowed_domains, ["Example.com", "b.test"]);
  assert.equal(ssoPayload({ ...form, clientSecret: "s3" }, {}).client_secret, "s3");
});

test("error codes become plain sentences", () => {
  for (const code of ["invalid_issuer", "invalid_client_id", "invalid_client_secret", "invalid_domains", "invalid_group_claim", "invalid_role_mapping",
    "client_secret_required", "organisation_admin_only", "mfa_required", "sso_not_available_for_platform"]) {
    const text = ssoSaveError(new ApiError(400, "raw", code));
    assert.ok(text.length > 20 && !text.includes(code) && text !== "raw", code);
  }
  assert.match(ssoSaveError(new ApiError(503, "x", "backend_error")), /Try again/);
});

test("the login page never shows text taken from the address bar", () => {
  assert.equal(ssoErrorMessage(null), null);
  for (const code of ["failed", "cancelled", "expired", "unavailable", "rate_limited", "<b>x</b>"]) {
    const m = ssoErrorMessage(code)!;
    assert.ok(m.length > 10 && !m.includes("<b>"), code);
  }
});

test("an email typed as the organisation gets a plain sentence", () => {
  assert.match(ssoErrorMessage("organisation_name_only")!, /organisation name, not an email/);
});

test("resetting a link: refusals are said plainly, never as success", async () => {
  const real = globalThis.fetch;
  try {
    for (const [status, want] of [[404, /not found|not available/i], [503, /could not be confirmed/i]] as const) {
      globalThis.fetch = (async () => Response.json({ error: "x" }, { status })) as typeof fetch;
      await assert.rejects(resetSsoLink("u1"), want);
    }
    let url = "";
    globalThis.fetch = (async (u: string) => { url = u; return Response.json({ ok: true }); }) as typeof fetch;
    await resetSsoLink("u1");
    assert.equal(url, "/api/sso/links/u1");
  } finally {
    globalThis.fetch = real;
  }
});

test("requiring single sign-on: state is read strictly and every refusal has its own words", () => {
  const on = parseSsoConfig({ ...wire, sso_only: true, sso_only_ready: true, admin_passwords_until: "2030-01-01T00:00:00Z" });
  assert.deepEqual([on.ssoOnly, on.ssoOnlyReady, on.adminPasswordsUntil], [true, true, "2030-01-01T00:00:00Z"]);
  assert.equal(parseSsoConfig({ ...wire, sso_only: "yes" }).ssoOnly, false);
  const texts = ["sso_only_enabled", "sso_not_enabled", "sso_not_verified"].map((c) => ssoSaveError(new ApiError(409, "raw", c)));
  assert.equal(new Set([...texts, ssoSaveError(new ApiError(503, "x"))]).size, 4);
});
