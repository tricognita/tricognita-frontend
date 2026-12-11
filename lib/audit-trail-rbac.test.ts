import test from "node:test";
import assert from "node:assert/strict";
import type { Role } from "./auth";
import { apiRequiredRoles } from "./api-authz";
import { isRoleAllowed } from "./dashboard-authz";
import { canDo } from "./rbac";

// The Go API serves /api/audit-trail at the OPERATOR tier (ADMIN, SECOPS, SOC_LEAD, DEVSECOPS, CLOUD_ENGINEER) and answers 403 to
// the AUTO-tier roles, VIEWER included. The BFF route map must say the same, so a Viewer is refused at the edge.
const OPERATOR_TIER: Role[] = ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER"];
const AUTO_TIER: Role[] = ["VIEWER", "CLIENT", "AUDITOR", "RED_TEAMER", "FINOPS_ANALYST"];

test("the BFF route map for /api/audit-trail equals the Go OPERATOR tier", () => {
  const roles = apiRequiredRoles("/api/audit-trail");
  assert.ok(Array.isArray(roles));
  assert.deepEqual([...(roles as Role[])].sort(), [...OPERATOR_TIER].sort());
  for (const r of AUTO_TIER) assert.ok(!(roles as Role[]).includes(r), `${r} must not be listed`);
});

test("a Viewer is refused in all three places: API route map, page route map, capability (nav and page guard)", () => {
  assert.ok(!(apiRequiredRoles("/api/audit-trail") as Role[]).includes("VIEWER"));
  assert.equal(isRoleAllowed("/dashboard/audit-trail", "VIEWER"), false);
  assert.equal(canDo("VIEWER", "viewAuditTrail"), false);
});
