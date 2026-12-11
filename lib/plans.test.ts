/**
 * Plan alignment guardrails (audit 2026-12-06): the frontend plan catalogue
 * must use exactly the plan ids the Go API accepts, entitlements must not
 * promise what is unverified or unenforced, and the lib/rbac.ts plan gates
 * must agree with the features shown.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { API_ACCEPTED_PLAN_IDS, PLANS, PLAN_ORDER, PLAN_QUOTAS_ENFORCED, STRIPE_WEBHOOK_PLAN_IDS, featureAvailable, planFor } from "./plans";
import { canUsePlan } from "./rbac";

test("plan ids are exactly the ids the API accepts", () => {
  assert.deepEqual([...PLAN_ORDER].sort(), [...API_ACCEPTED_PLAN_IDS].sort());
  assert.deepEqual(Object.keys(PLANS).sort(), [...API_ACCEPTED_PLAN_IDS].sort());
  for (const [id, def] of Object.entries(PLANS)) assert.equal(def.id, id);
});

test("stripe webhook plan ids match valid paid API plan ids and unknown plans fail closed to free", () => {
  for (const id of STRIPE_WEBHOOK_PLAN_IDS) {
    assert.ok(API_ACCEPTED_PLAN_IDS.includes(id), `stripe webhook plan ${id} missing from API_ACCEPTED_PLAN_IDS`);
    assert.notEqual(id, "free");
  }
  assert.equal(planFor("growth").id, "free");
  assert.equal(planFor("pro").id, "free");
  assert.equal(planFor(undefined).id, "free");
});

test("quotas are declared not enforced; no unverified capability is promised", () => {
  assert.equal(PLAN_QUOTAS_ENFORCED, false);
  for (const p of PLAN_ORDER) {
    for (const k of ["autonomous_remediation", "ai_remediation", "multi_account", "soc2_evidence_pack", "executive_reporting", "attack_graph", "siem_export", "priority_support", "customer_managed_kms"] as const) {
      assert.equal(featureAvailable(p, k), false, `${p} promises ${k}`);
    }
  }
});

test("displayed plan features agree with the rbac plan gates", () => {
  for (const p of PLAN_ORDER) {
    assert.equal(featureAvailable(p, "zero_trust"), canUsePlan(p, "viewZeroTrust"), `${p} zero_trust`);
    assert.equal(featureAvailable(p, "policy_management"), canUsePlan(p, "managePolicies"), `${p} policy_management`);
  }
});
