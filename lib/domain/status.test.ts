import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTROL_STATUS,
  CONTROL_STATUS_ORDER,
  EVIDENCE_INTEGRITY,
  NOT_ASSESSED_REASON,
  REMEDIATION_VERDICT,
  SEVERITY_ORDER,
  VERIFICATION_STATE,
  needsAttention,
} from "./status";

test("only PASS/VERIFIED states carry success intent", () => {
  assert.equal(CONTROL_STATUS.PASS.intent, "success");
  for (const s of ["FAIL", "DRIFTED", "VERIFYING", "EXCEPTION", "NOT_ASSESSED"] as const) {
    assert.notEqual(CONTROL_STATUS[s].intent, "success", `CONTROL_STATUS.${s} must not be success`);
  }

  assert.equal(EVIDENCE_INTEGRITY.VERIFIED.intent, "success");
  assert.notEqual(EVIDENCE_INTEGRITY.FAILED.intent, "success");
  assert.notEqual(EVIDENCE_INTEGRITY.UNCHECKED.intent, "success");

  assert.equal(REMEDIATION_VERDICT.REMEDIATED.intent, "success");
  for (const v of ["PENDING", "NOT_EFFECTIVE", "UNVERIFIED", "FAILED", "REJECTED", "ROLLED_BACK"] as const) {
    assert.notEqual(REMEDIATION_VERDICT[v].intent, "success", `REMEDIATION_VERDICT.${v} must not be success`);
  }

  assert.equal(VERIFICATION_STATE.VERIFIED.intent, "success");
  for (const st of ["PENDING", "VERIFYING", "FAILED"] as const) {
    assert.notEqual(VERIFICATION_STATE[st].intent, "success", `VERIFICATION_STATE.${st} must not be success`);
  }
});

test("needsAttention flags FAIL and DRIFTED, and ordering puts worst states before PASS", () => {
  assert.equal(needsAttention("FAIL"), true);
  assert.equal(needsAttention("DRIFTED"), true);
  assert.equal(needsAttention("PASS"), false);
  assert.equal(needsAttention("NOT_ASSESSED"), false);

  assert.ok(CONTROL_STATUS_ORDER.DRIFTED < CONTROL_STATUS_ORDER.PASS);
  assert.ok(CONTROL_STATUS_ORDER.FAIL < CONTROL_STATUS_ORDER.PASS);
  assert.ok(CONTROL_STATUS_ORDER.NOT_ASSESSED < CONTROL_STATUS_ORDER.PASS);

  assert.ok(SEVERITY_ORDER.CRITICAL < SEVERITY_ORDER.HIGH);
  assert.ok(SEVERITY_ORDER.HIGH < SEVERITY_ORDER.MEDIUM);
  assert.ok(SEVERITY_ORDER.MEDIUM < SEVERITY_ORDER.LOW);
});

test("every NOT_ASSESSED_REASON has a non-empty plain-language explanation", () => {
  const keys = Object.keys(NOT_ASSESSED_REASON) as Array<keyof typeof NOT_ASSESSED_REASON>;
  assert.ok(keys.length >= 8);
  for (const k of keys) {
    assert.ok(NOT_ASSESSED_REASON[k].trim().length > 0, `empty reason for ${k}`);
  }
});
