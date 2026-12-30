import test from "node:test";
import assert from "node:assert/strict";
import {
  EXECUTION_BASIS,
  RECORD_EVIDENCE_INTEGRITY,
  RECORD_INTEGRITY,
  RECORD_OUTCOME,
} from "./assurance-record";

test("RECORD_OUTCOME marks only verified FIXED as success", () => {
  assert.equal(RECORD_OUTCOME.FIXED.intent, "success");
  for (const outcome of ["DID_NOT_FIX", "NOT_VERIFIED", "PENDING", "FAILED", "REJECTED", "EXPIRED"] as const) {
    assert.notEqual(RECORD_OUTCOME[outcome].intent, "success", `${outcome} must never read as success`);
  }
  assert.match(RECORD_OUTCOME.NOT_VERIFIED.meaning, /not shown as fixed/i);
});

test("RECORD_INTEGRITY marks only VERIFIED as success and keeps UNCHECKED/FAILED/NO_EVIDENCE honest", () => {
  assert.equal(RECORD_INTEGRITY.VERIFIED.intent, "success");
  assert.equal(RECORD_INTEGRITY.FAILED.intent, "danger");
  assert.equal(RECORD_INTEGRITY.UNCHECKED.intent, "warning");
  assert.equal(RECORD_INTEGRITY.NO_EVIDENCE.intent, "neutral");
  assert.match(RECORD_INTEGRITY.UNCHECKED.meaning, /not reported as sound/i);
  assert.match(RECORD_EVIDENCE_INTEGRITY.FAILED, /FAILED/);
  assert.match(RECORD_EVIDENCE_INTEGRITY.MISSING, /MISSING/);
});

test("EXECUTION_BASIS distinguishes Tricognita-recorded from customer-stated", () => {
  assert.equal(EXECUTION_BASIS.RECORDED_BY_TRICOGNITA, "Recorded by Tricognita");
  assert.equal(EXECUTION_BASIS.CUSTOMER_STATED, "Customer-stated");
});
