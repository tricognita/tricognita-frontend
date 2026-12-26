import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { assignedLabel, validateAssigned } from "./finding-ownership";
import { ruleErrorText, ruleTargetText, validateRules, type OwnershipRule } from "./ownership-rules";

const rule = (over: Partial<OwnershipRule> = {}): OwnershipRule => ({
  id: "r1", account_id: null, resource_id: null, resource_name: "", region: "", resource_type: "", owner: { id: "u", name: "Ana" }, created_at: "2026-12-20T10:00:00Z", ...over,
});

test("a rule says in words what it covers", () => {
  const name = () => "Production";
  assert.equal(ruleTargetText(rule({ account_id: "a" }), name), "Everything in Production");
  assert.equal(ruleTargetText(rule({ resource_type: "s3_bucket", region: "eu-west-1" }), name), "Every s3_bucket in every account, eu-west-1");
  assert.equal(ruleTargetText(rule({ resource_id: "x", resource_name: "logs" }), name), "Asset: logs");
});

test("an owner who left is unassigned, never someone else", () => {
  assert.equal(assignedLabel(null), "Unassigned");
  assert.equal(assignedLabel({ owner: null, source: "rule", owner_inactive: true }), "Unassigned: owner no longer active");
  assert.equal(assignedLabel({ owner: { id: "u", name: "Ana" }, source: "rule" }), "Ana");
  assert.equal(validateAssigned({ owner: null, source: "guess" }), false);
});

test("an incomplete answer is refused and refusals have words", () => {
  assert.equal(validateRules({ rules: [rule(), rule({ owner: null })] }), null);
  assert.notEqual(validateRules({ rules: [{ ...rule(), owner: undefined }] }), null);
  assert.notEqual(validateRules({}), null);
  assert.match(ruleErrorText(new ApiError(409, "x", "rule_exists")), /already a rule/);
  assert.match(ruleErrorText(new Error("network")), /could not confirm/);
});
