import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { NotImplementedError } from "@/lib/data/types";
import { SCIM_ROLES, parseNewScimToken, parseScimGroups, parseScimTokens, scimBaseUrl, scimError, scimRoleOptions } from "./scim";

const token = { id: "t1", name: "Directory", created_by: "admin@example.com", created_at: "2026-01-02T00:00:00Z", last_used_at: null, revoked_at: null };
const group = { id: "g1", display_name: "Operators", external_id: null, role: null, member_count: 2, created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-02T00:00:00Z" };

test("tokens and groups are read from the wire; an empty list stays empty", () => {
  assert.deepEqual(parseScimTokens({ tokens: [token] }), [
    { id: "t1", name: "Directory", createdBy: "admin@example.com", createdAt: "2026-01-02T00:00:00Z", lastUsedAt: null, revokedAt: null },
  ]);
  assert.deepEqual(parseScimGroups({ groups: [group] }), [{ id: "g1", displayName: "Operators", role: null, memberCount: 2 }]);
  assert.deepEqual(parseScimTokens({ tokens: [] }), []);
  assert.deepEqual(parseScimGroups({ groups: [] }), []);
});

test("an unreadable answer is an error, never an empty list", () => {
  for (const bad of [null, {}, "x", { tokens: null }, { tokens: [{}] }]) assert.throws(() => parseScimTokens(bad));
  for (const bad of [null, {}, { groups: [{ id: "g1" }] }]) assert.throws(() => parseScimGroups(bad));
  for (const bad of [null, {}, { token: "" }]) assert.throws(() => parseNewScimToken(bad));
  assert.equal(parseNewScimToken({ id: "t1", token: "secret-value" }), "secret-value");
});

test("the base address is the public API address plus /scim/v2, or nothing", () => {
  assert.equal(scimBaseUrl("https://api.example.com"), "https://api.example.com/scim/v2");
  assert.equal(scimBaseUrl(null), null);
});

test("each refusal has a plain sentence", () => {
  const say = (status: number, code: string) => scimError(new ApiError(status, "", code));
  assert.match(say(409, "last_admin"), /last administrator/i);
  assert.match(say(403, "mfa_required"), /two-step verification/i);
  assert.match(say(403, "organisation_admin_only"), /administrator/i);
  assert.match(say(403, "scim_not_available_for_platform"), /not available/i);
  assert.match(scimError(new NotImplementedError("x")), /not available/i);
  assert.match(scimError(new Error("boom")), /could not/i);
  assert.ok(!scimError(new Error("boom")).includes("boom"));
});

test("a deployment without provisioning says so, also when something is sent to it", () => {
  assert.match(scimError(new ApiError(501, "failed", "scim_not_available")), /not available on this deployment/);
});

test("a role this screen does not offer is still shown, never as no role", () => {
  assert.deepEqual(scimRoleOptions("SOC_LEAD").at(-1), { value: "SOC_LEAD", label: "SOC_LEAD" });
  assert.equal(scimRoleOptions("ADMIN").length, SCIM_ROLES.length);
  assert.equal(scimRoleOptions(null).length, SCIM_ROLES.length);
});
