/**
 * One statement of the role facts this frontend and the API both rely on: role-contract.json. The API repository holds
 * the same file and checks it against the API's own code; this file checks it against ours. Change both copies together.
 * The tier each role's token carries is checked in jit-scope-contract.test.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import type { Role } from "@/lib/auth";
import { canDo, type Capability } from "@/lib/rbac";
import { ROLES_BY_CAPABILITY } from "@/lib/rbac-roster";
import { PRODUCT_ROLE_OF } from "@/lib/domain/roles";
import { apiRequiredRoles } from "../api-authz";

const { role_tier, actions } = JSON.parse(readFileSync(new URL("./role-contract.json", import.meta.url), "utf8")) as {
  role_tier: Record<Role, string>;
  actions: Record<string, Role[]>;
};
const ROLES = Object.keys(PRODUCT_ROLE_OF).sort() as Role[];

const BY_CAPABILITY: Record<string, Capability> = {
  approve_remediation: "approveRemediation",
  manage_exceptions: "manageExceptions",
  read_remediation_evidence: "viewRemediationEvidence",
};
const BY_ROUTE: Record<string, [string, string]> = {
  manage_exceptions: ["/api/exceptions", "POST"],
  read_remediation_evidence: ["/api/remediation/x/evidence", "GET"],
  read_audit_events: ["/api/audit/events", "GET"],
  start_scan: ["/api/scans", "POST"],
};

test("the contract and this code know the same roles", () => {
  assert.deepEqual(Object.keys(role_tier).sort(), ROLES);
});

test("the pages, the edge and the API admit the same roles to each shared action", () => {
  for (const [action, roles] of Object.entries(actions)) {
    const capability = BY_CAPABILITY[action];
    const route = BY_ROUTE[action];
    assert.ok(capability || route, `${action} is checked nowhere`);
    if (capability) assert.deepEqual(ROLES.filter((r) => canDo(r, capability)), roles, `${action}: pages`);
    if (route) assert.deepEqual([...(apiRequiredRoles(...route) as Role[])].sort(), roles, `${action}: edge`);
  }
});

test("the roster shown to customers is the rule the pages apply", () => {
  for (const [capability, roles] of Object.entries(ROLES_BY_CAPABILITY) as [Capability, Role[]][]) {
    assert.deepEqual(ROLES.filter((r) => canDo(r, capability)), [...roles].sort(), capability);
  }
});
