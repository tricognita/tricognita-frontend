import { test } from "node:test";
import assert from "node:assert/strict";
import { requiresFreshLiveness } from "./api-authz";

// Which requests the edge decides on a lookup made for that request (lib/session-live.ts `fresh`).

test("every mutation is checked fresh, on any route", () => {
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const p of ["/api/auth/users", "/api/auth/users/u1", "/api/remediation/x/approve", "/api/alert-routes", "/api/auth/admin-reset-mfa"]) {
      assert.equal(requiresFreshLiveness(p, m), true, `${m} ${p}`);
    }
  }
});

test("reads of administrative surfaces are checked fresh", () => {
  for (const p of ["/api/auth/users", "/api/auth/users/u1", "/api/admin/platform", "/api/admin/commercial", "/api/aria/config/healing-mode"]) {
    assert.equal(requiresFreshLiveness(p, "GET"), true, p);
  }
});

test("ordinary reads keep the short cache (Go refuses a voided session on data routes itself)", () => {
  for (const p of ["/api/controls", "/api/findings", "/api/evidence", "/api/auth/me"]) {
    assert.equal(requiresFreshLiveness(p, "GET"), false, p);
  }
});

test("service-key and BFF-local reads that Go's sat check cannot protect are checked fresh", () => {
  for (const p of ["/api/auth/mfa", "/api/notifications", "/api/usage", "/api/feedback"]) {
    assert.equal(requiresFreshLiveness(p, "GET"), true, p);
  }
});

test("platform-only surfaces are checked fresh even where they are classified for any role", () => {
  for (const p of ["/api/system-health", "/api/system-health/e2e", "/api/email-logs", "/api/export", "/api/datasets/export", "/api/organizations"]) {
    assert.equal(requiresFreshLiveness(p, "GET"), true, p);
  }
});

test("a path that only shares leading characters with a fresh read is not swept in", () => {
  for (const p of ["/api/usage-other", "/api/feedbackx", "/api/auth/mfa-x", "/api/notificationsx"]) {
    assert.equal(requiresFreshLiveness(p, "GET"), false, p);
  }
});

test("self-reads stay on the short cache: they return the caller's own record only", () => {
  for (const p of ["/api/auth/me", "/api/auth/account", "/api/scan/status", "/api/onboarding/status"]) {
    assert.equal(requiresFreshLiveness(p, "GET"), false, p);
  }
});
