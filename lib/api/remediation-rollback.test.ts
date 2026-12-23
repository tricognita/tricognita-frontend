/**
 * W3-05 / W3-03: the rollback route plan, who is offered a rollback, approval progress taken only from the
 * server, and an evidence trail whose failure never reads as "no evidence".
 */
import { isAwaitingVerification, remediationQueue, remediationsNeedingAction } from "@/lib/domain";
import test from "node:test";
import assert from "node:assert/strict";

import {
  approveRemediation,
  evidenceTrailView,
  fetchRemediationEvidence,
  planRemediationRollback,
  validateNewRequestId,
  requestRemediationRollback,
} from "./remediation";
import { toApprovalProgress, toRemediation } from "./adapters/remediation";
import { openRollbackOf, remediationRollbackOffered, type Remediation, type RemediationState } from "@/lib/domain";
import { canDo } from "@/lib/rbac";
import type { Role } from "@/lib/auth";

const ID = "3f2b8c1a-9d4e-4f6a-8b2c-1a2b3c4d5e6f";
const APPROVERS = ["ADMIN", "SECOPS", "SOC_LEAD"];
const ROLES = [...APPROVERS, "DEVSECOPS", "CLOUD_ENGINEER", "AUDITOR", "VIEWER", "CLIENT", "RED_TEAMER", "FINOPS_ANALYST", "DESIGNER"];
const STATES: RemediationState[] = [
  "NOT_STARTED", "PENDING_APPROVAL", "APPROVED", "EXECUTING", "APPLIED",
  "COMPLETED", "PARTIAL", "FAILED", "REJECTED", "EXPIRED",
];

function answer(status: number, body: unknown) {
  const calls: { path: string; method?: string }[] = [];
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ path: String(input), method: init?.method });
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  }) as typeof fetch;
  return calls;
}

test("rollback is planned only for approver roles", () => {
  for (const role of ROLES) {
    const plan = planRemediationRollback(role, ID);
    if (APPROVERS.includes(role)) assert.deepEqual(plan, { ok: true, path: `/api/remediation/${ID}/rollback` }, role);
    else assert.deepEqual(plan, { ok: false, status: 403, error: "forbidden" }, role);
  }
  assert.equal(planRemediationRollback(undefined, ID).ok, false);
});

test("a malformed id is 404 before anything goes upstream", () => {
  for (const id of ["", "r1", "..", `${ID}/execute`, `${ID}?x=1`, ` ${ID}`]) {
    assert.deepEqual(planRemediationRollback("ADMIN", id), { ok: false, status: 404, error: "not_found" }, id);
  }
});

test("rollback is offered only for an applied, server-marked rollbackable fix, to an approver", () => {
  for (const state of STATES) {
    for (const role of ROLES) {
      for (const canRollback of [true, false, undefined]) {
        const r = { state, canRollback } as Remediation;
        assert.equal(
          remediationRollbackOffered(r, canDo(role as Role, "approveRemediation")),
          state === "APPLIED" && canRollback === true && APPROVERS.includes(role),
          `${state} ${role} ${canRollback}`,
        );
      }
    }
  }
});

test("approval progress exists only when the server sent both numbers", () => {
  assert.deepEqual(toApprovalProgress({ approvals: 1, approvalsRequired: 2 }), { have: 1, need: 2 });
  for (const body of [{}, { approvals: 1 }, { approvalsRequired: 2 }, { approvals: "1", approvalsRequired: "2" }, null]) {
    assert.equal(toApprovalProgress(body), undefined, JSON.stringify(body));
  }
  const dto = {
    id: ID, controlId: "c", action: "a", summary: "", state: "REQUESTED", outcome: "PENDING",
    requestedBy: "a@b.c", requestedAt: "2026-09-20T00:00:00Z",
  };
  const bare = toRemediation(dto);
  assert.equal(bare.approvals, undefined);
  assert.equal(bare.canRollback, undefined);
  assert.equal(bare.rollbackOf, undefined);
  const full = toRemediation({ ...dto, approvals: 1, approvalsRequired: 2, canRollback: true, rollbackOf: ID } as typeof dto);
  assert.deepEqual(full.approvals, { have: 1, need: 2 });
  assert.equal(full.canRollback, true);
  assert.equal(full.rollbackOf, ID);
});

test("approve returns the server progress and nothing when it sent none", async () => {
  answer(200, { id: ID, state: "REQUESTED", approvals: 1, approvalsRequired: 2 });
  assert.deepEqual(toApprovalProgress(await approveRemediation(ID)), { have: 1, need: 2 });
  answer(200, { id: ID, state: "APPROVED" });
  assert.equal(toApprovalProgress(await approveRemediation(ID)), undefined);
});

test("a self-approval refusal reaches the reader in the server own words", async () => {
  const reason = "a remediation must be approved by someone other than the person who requested it";
  answer(403, { error: reason });
  await assert.rejects(() => approveRemediation(ID), { message: reason });
});

test("rollback posts to the id-scoped verb and a refusal is an error", async () => {
  const calls = answer(202, { id: "n1", rollbackOf: ID, state: "REQUESTED" });
  await requestRemediationRollback(ID);
  assert.deepEqual(calls, [{ path: `/api/remediation/${ID}/rollback`, method: "POST" }]);
  answer(409, { error: "this remediation cannot be rolled back" });
  await assert.rejects(() => requestRemediationRollback(ID), { message: "this remediation cannot be rolled back" });
});

test("a failed evidence read is an error state, never an empty trail", async () => {
  for (const [status, body] of [[502, { error: "backend_unreachable" }], [404, {}], [200, {}]] as const) {
    answer(status, body);
    await assert.rejects(() => fetchRemediationEvidence(ID), String(status));
  }
  answer(200, { requestId: ID, events: [] });
  assert.deepEqual(await fetchRemediationEvidence(ID), []);

  assert.equal(evidenceTrailView({ isLoading: false, error: new Error("x") }), "error");
  assert.equal(evidenceTrailView({ isLoading: false, unavailable: true }), "error");
  assert.equal(evidenceTrailView({ isLoading: false, error: new Error("x"), data: [] }), "error");
  assert.equal(evidenceTrailView({ isLoading: true }), "loading");
  assert.equal(evidenceTrailView({ isLoading: false, data: [] }), "empty");
});

test("an undone fix reads as rolled back and waits on no one", () => {
  const base = { controlId: "C", action: "a", summary: "s", requestedBy: "u", requestedAt: "2026-01-01T00:00:00Z" };
  const original = toRemediation({ ...base, id: "o", state: "ROLLED_BACK", outcome: "ROLLED_BACK" });
  const request = toRemediation({ ...base, id: "r", state: "SUCCEEDED", outcome: "ROLLED_BACK", rollbackOf: "o" });
  assert.equal(original.state, "ROLLED_BACK");
  assert.equal(request.verdict, "ROLLED_BACK");
  const queue = remediationQueue([original, request]);
  assert.deepEqual(queue.closed.map((r) => r.id).sort(), ["o", "r"]);
  assert.equal(remediationsNeedingAction(queue), 0);
  assert.equal(isAwaitingVerification(request), false);
});

test("a rollback counts as asked only while its request is still open", () => {
  const rb = (state: RemediationState, rollbackOf = "orig") => ({ id: "rb", state, rollbackOf }) as Remediation;
  for (const state of STATES) {
    const open = ["PENDING_APPROVAL", "APPROVED", "EXECUTING"].includes(state);
    assert.equal(openRollbackOf("orig", [rb(state)]) !== undefined, open, state);
  }
  assert.equal(openRollbackOf("orig", [rb("APPROVED", "other")]), undefined);
});

test("a rollback answer with no usable id is not a success", () => {
  for (const b of [null, {}, { id: 1 }, { id: "" }, { id: "  " }]) assert.notEqual(validateNewRequestId(b), null);
  assert.equal(validateNewRequestId({ id: "n1" }), null);
});
