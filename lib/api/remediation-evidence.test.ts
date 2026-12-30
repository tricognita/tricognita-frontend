import test from "node:test";
import assert from "node:assert/strict";
import {
  planRemediationEvidence,
  shapeRemediationEvidence,
  validateRemediationEvidence,
} from "./remediation-evidence";

const VALID_ID = "11111111-2222-4333-8444-555555555555";

test("planRemediationEvidence enforces role and UUID validation before upstream call", () => {
  assert.deepEqual(planRemediationEvidence("AUDITOR", VALID_ID), {
    ok: true,
    path: `/api/remediation/${VALID_ID}/evidence`,
  });
  assert.deepEqual(planRemediationEvidence("VIEWER", VALID_ID), {
    ok: false,
    status: 403,
    error: "forbidden",
  });
  assert.deepEqual(planRemediationEvidence(null, VALID_ID), {
    ok: false,
    status: 403,
    error: "forbidden",
  });
  for (const badId of ["", "not-a-uuid", "../other", `${VALID_ID}/extra`]) {
    assert.deepEqual(planRemediationEvidence("ADMIN", badId), {
      ok: false,
      status: 404,
      error: "not_found",
    });
  }
});

test("validateRemediationEvidence rejects malformed bodies missing events list", () => {
  assert.equal(validateRemediationEvidence({ events: [] }), null);
  for (const bad of [null, undefined, {}, { events: "nope" }, []]) {
    assert.equal(validateRemediationEvidence(bad), "missing events list");
  }
});

test("shapeRemediationEvidence strips unknown/private fields and keeps named audit fields", () => {
  const shaped = shapeRemediationEvidence(
    {
      events: [
        {
          auditId: "a1",
          seq: 7,
          action: "remediation.verify",
          actor: "system",
          at: "2026-12-30T00:00:00Z",
          hash: "sha256:abc",
          outcome: "DID_NOT_FIX",
          verificationStatus: "FAIL",
          secret: "must-never-leak",
          internalNote: "private",
        },
      ],
    },
    VALID_ID,
  );

  assert.equal(shaped.requestId, VALID_ID);
  assert.deepEqual(shaped.events, [
    {
      auditId: "a1",
      seq: 7,
      action: "remediation.verify",
      actor: "system",
      at: "2026-12-30T00:00:00Z",
      hash: "sha256:abc",
      outcome: "DID_NOT_FIX",
      verificationStatus: "FAIL",
    },
  ]);
  assert.equal("secret" in (shaped.events[0] as unknown as Record<string, unknown>), false);
  assert.equal("internalNote" in (shaped.events[0] as unknown as Record<string, unknown>), false);
});
