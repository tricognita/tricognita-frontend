import { test, expect } from "@playwright/test";
import { goClient } from "../support/go";
import { newClient } from "../support/api";

// LOCAL. GO-2026-6909 (github.com/crewjam/saml v0.4.14: nil-pointer panic on an assertion without Issuer;
// namespace-blind Subject.NameID) has no upstream fix. The Go API links the library but withdraws every SSO entry
// point before any SAML work (auth/sso.go: `const ssoEnabled = false`, 501 sso_not_available). This spec pins that,
// against the real API and through the BFF, so a release that re-enables SSO cannot do so silently.

const SAML_PATHS = [
  "/api/auth/sso/saml/e2e-acme/saml/acs",
  "/api/auth/sso/saml/e2e-acme/saml/metadata",
  "/api/auth/sso/saml/any-tenant/anything",
];
const OIDC_PATHS = ["/api/auth/sso/oidc/init", "/api/auth/sso/oidc/callback"];
// A forged, Issuer-less assertion: the shape that triggers the advisory's nil-pointer path if parsing were reached.
const FORGED = "SAMLResponse=" + encodeURIComponent(Buffer.from(
  '<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"><saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"/></samlp:Response>',
).toString("base64"));

test("Go API: every SAML and OIDC entry point answers 501 sso_not_available before any parsing, unauthenticated", async () => {
  const go = await goClient();
  for (const p of [...SAML_PATHS, ...OIDC_PATHS]) {
    for (const r of [
      await go.get(p),
      await go.post(p, { data: FORGED, headers: { "Content-Type": "application/x-www-form-urlencoded" } }),
    ]) {
      expect(r.status(), p).toBe(501);
      expect(await r.json(), p).toEqual({ error: "sso_not_available" });
    }
  }
});

test("BFF: there is no SSO route, so a browser cannot reach the SAML processing path through the frontend either", async () => {
  const c = await newClient();
  for (const p of [...SAML_PATHS, ...OIDC_PATHS]) {
    const r = await c.post(p, { data: FORGED, headers: { "Content-Type": "application/x-www-form-urlencoded" }, maxRedirects: 0 });
    expect([401, 403, 404, 405], `${p} -> ${r.status()}`).toContain(r.status());
  }
});
