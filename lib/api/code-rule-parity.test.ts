import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterRuleParity,
  formatParityReason,
  parseCodeRuleParity,
  ruleCloudChecks,
  ruleParityStatus,
  ruleParitySummary,
  validateCodeRuleParity,
  type CodeRuleParityEntry,
} from "./code-rule-parity";

const MATCHED: CodeRuleParityEntry = {
  rule_id: "IAC-001",
  title: "S3 bucket allows public access",
  resource_types: ["aws_s3_bucket"],
  native_check: "s3_bucket_public_access",
  check_by_type: { aws_s3_account: "s3_account_public_access" },
  tricognita_control: "EXAMPLE-1",
};
const NO_CHECK: CodeRuleParityEntry = {
  rule_id: "IAC-002",
  title: "Terraform variable has no description",
  resource_types: ["variable"],
  native_check: "none",
  tricognita_control: "",
  reason: "Only exists in source code, not in the running cloud.",
};
const UNKNOWN_ROW: CodeRuleParityEntry = { rule_id: "IAC-003", title: "No answer recorded", resource_types: [], native_check: "", tricognita_control: "" };
const SUMMARY = { total: 2, mapped: 1, unmapped: 1, with_control: 1 };

test("accepts the API's answer and rejects incomplete ones", () => {
  assert.equal(validateCodeRuleParity({ rules: [MATCHED, NO_CHECK], summary: SUMMARY }), null);
  assert.equal(parseCodeRuleParity({ rules: [MATCHED], summary: SUMMARY }).rules[0].native_check, "s3_bucket_public_access");
  const bad = [
    null, [], {}, { rules: "nope", summary: SUMMARY }, { rules: [MATCHED] }, { rules: [], summary: { ...SUMMARY, mapped: -1 } },
    ...[{ rule_id: "" }, { native_check: undefined }, { resource_types: "x" }, { check_by_type: { a: 1 } }, { reason: 5 }].map((r) => ({ rules: [{ ...MATCHED, ...r }], summary: SUMMARY })),
  ];
  for (const item of bad) {
    assert.notEqual(validateCodeRuleParity(item), null, JSON.stringify(item));
    assert.throws(() => parseCodeRuleParity(item));
  }
});

test("a rule is matched only when a cloud check is named", () => {
  assert.equal(ruleParityStatus(MATCHED), "matched");
  assert.equal(ruleParityStatus(NO_CHECK), "no_cloud_check");
  assert.equal(ruleParityStatus(UNKNOWN_ROW), "unknown");
  assert.deepEqual(ruleCloudChecks(MATCHED), ["s3_bucket_public_access", "s3_account_public_access"]);
  assert.deepEqual(ruleCloudChecks({ native_check: "none", check_by_type: { a: "none" } }), []);
  assert.deepEqual(ruleParitySummary([MATCHED, NO_CHECK, UNKNOWN_ROW]), { total: 3, matched: 1, noCloudCheck: 1, unknown: 1 });
});

test("filterRuleParity filters by status and search text across rule and cloud fields", () => {
  const all = [MATCHED, NO_CHECK, UNKNOWN_ROW];
  assert.deepEqual(filterRuleParity(all, "all", ""), all);
  assert.deepEqual(filterRuleParity(all, "matched", ""), [MATCHED]);
  assert.deepEqual(filterRuleParity(all, "no_cloud_check", ""), [NO_CHECK]);
  assert.deepEqual(filterRuleParity(all, "unknown", ""), [UNKNOWN_ROW]);
  assert.deepEqual(filterRuleParity(all, "all", "s3_bucket_public"), [MATCHED]);
  assert.deepEqual(filterRuleParity(all, "all", "source code"), [NO_CHECK]);
});

test("an empty reason are shown honestly", () => {
  assert.equal(formatParityReason("  Only in code.  "), "Only in code.");
  assert.equal(formatParityReason(""), "No reason was given.");
  assert.equal(formatParityReason(undefined), "No reason was given.");
});
