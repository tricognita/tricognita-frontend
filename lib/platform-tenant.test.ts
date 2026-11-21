import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PLATFORM_TENANT, resolvePlatformTenant } from "./platform-tenant";

// F-9: the BFF and Go read the same PLATFORM_TENANT_SLUG with the same default
// and the same shape rule (Go: ^[a-z][a-z0-9-]{1,61}[a-z0-9]$).

test("defaults to the same literal Go uses", () => {
  assert.equal(DEFAULT_PLATFORM_TENANT, "tricognita-global");
  assert.equal(resolvePlatformTenant({}), "tricognita-global");
  assert.equal(resolvePlatformTenant({ PLATFORM_TENANT_SLUG: "   " }), "tricognita-global");
});

test("honours a valid override, trimmed", () => {
  assert.equal(resolvePlatformTenant({ PLATFORM_TENANT_SLUG: " acme-platform " }), "acme-platform");
});

test("refuses a malformed override (fail closed, never used)", () => {
  for (const bad of ["Acme", "ab", "-acme", "acme-", "9acme", "acme_platform", "a".repeat(64)]) {
    assert.throws(() => resolvePlatformTenant({ PLATFORM_TENANT_SLUG: bad }), /PLATFORM_TENANT_SLUG/, bad);
  }
});

test("accepts the same boundary lengths Go does (3 and 63 characters)", () => {
  assert.equal(resolvePlatformTenant({ PLATFORM_TENANT_SLUG: "abc" }), "abc");
  const s63 = "a" + "b".repeat(61) + "c";
  assert.equal(resolvePlatformTenant({ PLATFORM_TENANT_SLUG: s63 }), s63);
});
