import test from "node:test";
import assert from "node:assert/strict";
import type { Role } from "@/lib/auth";
import { PRODUCT_ROLE_LABEL, PRODUCT_ROLE_OF, productRoleOf } from "./roles";

test("productRoleOf maps every known session role to a labelled product role", () => {
  for (const [role, productRole] of Object.entries(PRODUCT_ROLE_OF)) {
    assert.equal(productRoleOf(role as Role), productRole);
    assert.ok(PRODUCT_ROLE_LABEL[productRole].length > 0);
  }
  assert.equal(productRoleOf("ADMIN"), "ADMIN");
  assert.equal(productRoleOf("SECOPS"), "SECURITY_OPS");
  assert.equal(productRoleOf("SOC_LEAD"), "SECURITY_OPS");
  assert.equal(productRoleOf("DEVSECOPS"), "ENGINEERING");
  assert.equal(productRoleOf("CLOUD_ENGINEER"), "ENGINEERING");
  assert.equal(productRoleOf("AUDITOR"), "VIEWER");
  assert.equal(productRoleOf("VIEWER"), "VIEWER");
});

test("productRoleOf fails closed to null for missing or unrecognised roles", () => {
  assert.equal(productRoleOf(null), null);
  assert.equal(productRoleOf(undefined), null);
  assert.equal(productRoleOf("SUPER_UNKNOWN" as Role), null);
});
