import { test } from "node:test";
import assert from "node:assert/strict";
import { ENROL_PAGE, enrolOnlyMayCallApi, enrolOnlyMayViewPage, sessionVoidedByReset } from "./mfa-enrol";

test("an enrolment-only session may enrol, see itself and sign out, and nothing else", () => {
  for (const ok of ["/api/auth/mfa", "/api/auth/me", "/api/auth/logout"]) assert.equal(enrolOnlyMayCallApi(ok), true, ok);
  for (const no of [
    "/api/controls", "/api/users", "/api/organisations", "/api/auth/refresh", "/api/auth/login",
    "/api/auth/admin-reset-mfa", "/api/auth/reset-password", "/api/internal/identity/user", "/api/auth/mfa/", "/api/auth/mfa/x",
  ]) assert.equal(enrolOnlyMayCallApi(no), false, no);
});

test("an enrolment-only session may view only the account security page", () => {
  assert.equal(enrolOnlyMayViewPage(ENROL_PAGE), true);
  assert.equal(enrolOnlyMayViewPage(`${ENROL_PAGE}/`), true);
  for (const no of ["/dashboard", "/dashboard/admin/users", "/dashboard/account", `${ENROL_PAGE}/x`, "/dashboard/account/securityx", "/onboarding"])
    assert.equal(enrolOnlyMayViewPage(no), false, no);
});

test("a session issued before the reset is void; after it, or with no reset on record, it is not", () => {
  assert.equal(sessionVoidedByReset(1000, 0), false);
  assert.equal(sessionVoidedByReset(999, 1000), true);
  assert.equal(sessionVoidedByReset(1000, 1000), false);
  assert.equal(sessionVoidedByReset(1001, 1000), false);
});

test("a temporary password must rotate before MFA enrolment without granting product access", () => {
  for (const path of ["/api/auth/reset-password", "/api/auth/me", "/api/auth/logout"])
    assert.equal(enrolOnlyMayCallApi(path, true), true, path);
  for (const path of ["/api/auth/mfa", "/api/auth/refresh", "/api/auth/admin-reset-password", "/api/scans", "/api/organisations"])
    assert.equal(enrolOnlyMayCallApi(path, true), false, path);
  assert.equal(enrolOnlyMayCallApi("/api/auth/reset-password", false), false);
});
