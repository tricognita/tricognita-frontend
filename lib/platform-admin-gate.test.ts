import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PLATFORM_TENANT, isPlatformAdmin } from "./tenant-assign";

test("platform ADMIN is allowed", () => {
  assert.equal(isPlatformAdmin({ role: "ADMIN", tenantId: PLATFORM_TENANT }), true);
});

test("a customer-tenant ADMIN is refused (cross-tenant surfaces are platform-only)", () => {
  assert.equal(isPlatformAdmin({ role: "ADMIN", tenantId: "acme-corp" }), false);
});

test("platform-tenant users that are not ADMIN are refused", () => {
  for (const role of ["SECOPS", "AUDITOR", "VIEWER", "CLIENT", undefined]) {
    assert.equal(isPlatformAdmin({ role, tenantId: PLATFORM_TENANT }), false);
  }
});

test("missing or malformed session is refused", () => {
  assert.equal(isPlatformAdmin(null), false);
  assert.equal(isPlatformAdmin(undefined), false);
  assert.equal(isPlatformAdmin({ role: "ADMIN" }), false);
});

// Regression guard: these cross-tenant routes must use the platform gate, never a bare role check.
for (const f of ["commercial", "pilot-health", "incidents", "feedback"]) {
  test(`app/api/admin/${f}/route.ts uses isPlatformAdmin and has no bare ADMIN-only gate`, () => {
    const src = readFileSync(new URL(`../app/api/admin/${f}/route.ts`, import.meta.url), "utf8");
    assert.ok(src.includes("isPlatformAdmin(session)"), "must call isPlatformAdmin(session)");
    assert.ok(!src.includes('session.role !== "ADMIN"'), "bare role-only check must be gone");
  });
}
