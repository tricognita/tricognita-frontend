/**
 * Product read-surface authorization contract.
 *
 * Two lists decide whether a customer can see their own control state: the
 * capability roster (lib/rbac-roster.ts), which the pages consult, and the
 * middleware classification (lib/api-authz.ts), which the network enforces. If
 * they disagree, one of two bad things happens — a role sees a screen whose
 * data request 403s, or a role is handed data the roster says it may not read.
 *
 * This test pins them together for the product's read routes. It is separate
 * from rbac-authz-contract.test.ts, which checks middleware against each
 * handler's own guard; this one checks middleware against the product's
 * capability model.
 */
import test from "node:test";
import assert from "node:assert/strict";

import type { Role } from "@/lib/auth";
import type { Capability } from "@/lib/rbac";
import { ROLES_BY_CAPABILITY } from "@/lib/rbac-roster";
import { apiRequiredRoles } from "../api-authz";

// Each product read route and the capability that governs the screen it feeds.
const READ_ROUTES: Array<{ path: string; capability: Capability }> = [
  { path: "/api/controls", capability: "viewControls" },
  { path: "/api/controls/TC-IAM-01/results", capability: "viewControls" },
  { path: "/api/controls/TC-IAM-01/history", capability: "viewControls" },
  { path: "/api/verification-runs", capability: "viewControls" },
  { path: "/api/cloud-accounts", capability: "viewControls" },
  { path: "/api/evidence", capability: "viewEvidence" },
  { path: "/api/threats/detections", capability: "viewFindings" },
  { path: "/api/threats/settings", capability: "viewFindings" },
  { path: "/api/findings/ai-settings", capability: "viewFindings" },
  { path: "/api/findings/11111111-1111-4111-8111-111111111111/ticket", capability: "viewFindings" },
  { path: "/api/cloud/engine-coverage", capability: "viewFindings" },
  { path: "/api/cloud/problems", capability: "viewFindings" },
  { path: "/api/k8s/clusters", capability: "viewFindings" },
  { path: "/api/code/rule-parity", capability: "viewFindings" },
  { path: "/api/cloud/package-vulnerabilities/11111111-1111-4111-8111-111111111111/fix", capability: "viewFindings" },
  { path: "/api/k8s/coverage", capability: "viewFindings" },
  { path: "/api/code/license-policy", capability: "viewFindings" },
  { path: "/api/compliance/custom-frameworks", capability: "viewControls" },
  { path: "/api/compliance/evidence-package", capability: "viewEvidence" },
];

function sorted(roles: readonly Role[]): Role[] {
  return [...roles].sort();
}

test("every product read route is classified — none falls through to deny", () => {
  for (const { path } of READ_ROUTES) {
    const required = apiRequiredRoles(path);
    assert.notEqual(required, "deny", `${path} has no authorization policy`);
    assert.notEqual(required, "public", `${path} must not be public — it returns tenant data`);
  }
});

test("the network admits exactly the roles the capability roster admits", () => {
  for (const { path, capability } of READ_ROUTES) {
    const required = apiRequiredRoles(path);
    assert.ok(Array.isArray(required), `${path} should name its roles, got ${required}`);
    assert.deepEqual(
      sorted(required as Role[]),
      sorted(ROLES_BY_CAPABILITY[capability]),
      `${path} and ${capability} disagree about who may read it`,
    );
  }
});

test("evidence is readable by the same roles as controls, and by no more", () => {
  // The Evidence screen is the proof behind the Controls screen. A role that
  // can see a verdict must be able to see what backs it; a role that cannot see
  // the verdict must not learn it from the evidence list.
  assert.deepEqual(
    sorted(apiRequiredRoles("/api/evidence") as Role[]),
    sorted(apiRequiredRoles("/api/controls") as Role[]),
  );
});

test("a route nobody classified fails closed", () => {
  assert.equal(apiRequiredRoles("/api/not-a-real-product-route"), "deny");
  assert.equal(apiRequiredRoles("/api/proof"), "deny");
});

test("classification is by path segment: sub-paths inherit, a sibling route name fails closed", () => {
  // A list entry claims the path itself and everything beneath it ("/api/controls" claims
  // "/api/controls/TC-IAM-01/results", which is the point). It no longer claims a SIBLING whose name merely starts with
  // the same characters: "/api/evidence-exports" is not under "/api/evidence". Before this change startsWith made the
  // sibling inherit the roles by accident, so a new route could be classified without anyone deciding it. Now such a
  // route is denied until it is given its own entry.
  assert.equal(apiRequiredRoles("/api/evidence-exports"), "deny", "a sibling of /api/evidence must fail closed");
  assert.equal(apiRequiredRoles("/api/controlsx"), "deny");
  assert.deepEqual(
    sorted(apiRequiredRoles("/api/controls/TC-IAM-01/results") as Role[]),
    sorted(apiRequiredRoles("/api/controls") as Role[]),
    "a real sub-path still inherits its parent's roles",
  );
  assert.deepEqual(
    sorted(apiRequiredRoles("/api/evidence/record") as Role[]),
    sorted(apiRequiredRoles("/api/evidence") as Role[]),
    "/api/evidence/record is beneath /api/evidence",
  );
});
