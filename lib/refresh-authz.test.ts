import { test } from "node:test";
import assert from "node:assert/strict";
import { apiRequiredRoles } from "./api-authz";

// The refresh endpoint runs when the access cookie has expired, so the edge cannot demand a session
// cookie for it; the route authenticates the refresh token itself. Every OTHER auth route keeps its policy.
test("refresh is reachable without a session cookie; sibling auth routes are not", () => {
  assert.equal(apiRequiredRoles("/api/auth/refresh", "POST"), "public");
  assert.equal(apiRequiredRoles("/api/auth/password", "POST"), "any");
  assert.equal(apiRequiredRoles("/api/auth/reset-password", "POST"), "any");
  assert.equal(apiRequiredRoles("/api/auth/me", "GET"), "any");
  assert.deepEqual(apiRequiredRoles("/api/auth/admin-reset-mfa", "POST"), ["ADMIN"]);
});
