import { test } from "node:test";
import assert from "node:assert/strict";
import { customRoleError, parseCustomRoles } from "./custom-roles";
import { ApiError } from "./client";

const role = { id: "r1", name: "Reader", base_role: "VIEWER", capabilities: ["findings.view"], holders: 1 };
const person = { user_id: "u1", email: "a@example.com", name: "A", role: "VIEWER", custom_role_id: "r1", custom_role_name: "Reader", blocked: false };

test("roles and people are read as sent", () => {
  const s = parseCustomRoles({ roles: [role], people: [person, { ...person, user_id: "u2", custom_role_id: null, custom_role_name: undefined }] });
  assert.deepEqual([s.roles[0].baseRole, s.roles[0].holders, s.people[0].customRoleId, s.people[1].customRoleId], ["VIEWER", 1, "r1", null]);
});

test("an incomplete answer is an error, never a role or person shown with less than the truth", () => {
  for (const bad of [null, {}, { roles: [] }, { roles: [{ ...role, capabilities: null }], people: [] }, { roles: [{ ...role, holders: undefined }], people: [] }, { roles: [], people: [{ ...person, blocked: undefined }] }]) {
    assert.throws(() => parseCustomRoles(bad), JSON.stringify(bad));
  }
});

test("refusals are put into words", () => {
  assert.match(customRoleError(new ApiError(409, "x", "role_in_use")), /still has this role/);
  assert.match(customRoleError(new Error("boom")), /could not be completed/);
});
