import test from "node:test";
import assert from "node:assert/strict";

import type { RemediationPolicyDTO } from "../dto/remediation-governance";
import { planPolicyCreate } from "../remediation-governance";
import {
  blankPolicyForm,
  buildPolicyInput,
  describeWindow,
  formFromPolicy,
  loadState,
  policyStatus,
  switchState,
} from "./remediation-governance";

const NOW = new Date("2026-12-23T12:00:00Z");
const ACCOUNT = "123456789012";
const base: RemediationPolicyDTO = {
  policyId: "tenant", version: 1, level: "tenant", accountId: "", environment: "", resourceGroup: "", action: "",
  mode: "APPROVAL_BASED", approvals: 2, windows: [{ tz: "UTC", days: [1, 5], start: 90, end: 180 }], disabled: false,
  approvalTtlMinutes: 60,
};

test("an error or a missing answer is unknown or loading, never empty and never off", () => {
  assert.deepEqual(loadState(undefined, undefined), { kind: "loading" });
  assert.deepEqual(loadState([], undefined), { kind: "known", items: [] });
  // stale data after a failed reload is not the current state
  for (const data of [undefined, [], [base]]) assert.deepEqual(loadState(data, new Error("boom")), { kind: "unknown", message: "boom" });
  assert.equal(switchState(loadState(undefined, new Error("x")), ""), "unknown");
  assert.equal(switchState(loadState(undefined, undefined), ""), "unknown");
  assert.equal(switchState(loadState([], undefined), ""), "off");
  const on = { accountId: ACCOUNT, engaged: true, actor: "a", reason: "r", updatedAt: "t" };
  assert.equal(switchState(loadState([on], undefined), ACCOUNT), "on");
  assert.equal(switchState(loadState([on], undefined), ""), "off");
  assert.equal(switchState(loadState([{ ...on, engaged: false }], undefined), ACCOUNT), "off");
});

test("status and window wording", () => {
  assert.equal(policyStatus(base, NOW), "Active");
  assert.equal(policyStatus({ ...base, disabled: true }, NOW), "Disabled");
  assert.equal(policyStatus({ ...base, expiresAt: "2026-01-01T00:00:00Z" }, NOW), "Expired");
  assert.equal(describeWindow(base.windows![0]), "Mon, Fri 01:30–03:00 (UTC)");
  assert.equal(describeWindow({ tz: "UTC", days: [0], start: 1320, end: 60 }), "Sun 22:00–01:00 next day (UTC)");
});

test("a new version keeps the id, scope and limits, and the BFF accepts it", () => {
  const built = buildPolicyInput(formFromPolicy(base), [base], base);
  assert.ok(built.ok, JSON.stringify(built));
  assert.deepEqual(built.input, {
    policyId: "tenant", level: "tenant", mode: "APPROVAL_BASED", approvals: 2, approvalTtlMinutes: 60,
    windows: base.windows, disabled: false,
  });
  assert.ok(planPolicyCreate("ADMIN", JSON.stringify(built.input), NOW).ok);
});

test("new policies: derived ids, MANUAL has no approvers, AUTONOMOUS is not carried over", () => {
  const form = { ...blankPolicyForm(), level: "account" as const, accountId: ACCOUNT, mode: "MANUAL" as const };
  const built = buildPolicyInput(form, [base]);
  assert.ok(built.ok);
  assert.equal(built.input.policyId, `account-${ACCOUNT}`);
  assert.equal(built.input.approvals, 0);
  assert.equal(built.input.windows.length, 0);
  assert.equal("approvalTtlMinutes" in built.input, false);
  const taken = buildPolicyInput(form, [{ ...base, policyId: `account-${ACCOUNT}` }]);
  assert.equal(taken.ok && taken.input.policyId, `account-${ACCOUNT}-2`);
  const long = buildPolicyInput({ ...blankPolicyForm(), level: "action", action: "azure.sql.enable_transparent_data_encryption",
    accountId: "00000000-0000-0000-0000-00000000000A" }, []);
  assert.ok(long.ok && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(long.input.policyId), JSON.stringify(long));
  assert.equal(formFromPolicy({ ...base, mode: "AUTONOMOUS" }).mode, "APPROVAL_BASED");
});

test("form problems are caught, and an existing scope is not silently replaced", () => {
  const no = (f: Partial<ReturnType<typeof blankPolicyForm>>, current: RemediationPolicyDTO[] = []) =>
    assert.equal(buildPolicyInput({ ...blankPolicyForm(), ...f }, current).ok, false, JSON.stringify(f));
  no({}, [base]);
  no({ level: "account" });
  no({ level: "action" });
  no({ ttlMinutes: "abc" });
  no({ windowOn: true, days: [] });
  no({ windowOn: true, days: [1], start: "10:00", end: "10:00" });
  no({ windowOn: true, days: [1], start: "", end: "10:00" });
  no({ expires: "not-a-date" });
  // an id is kept only for the scope it already covers
  const moved = buildPolicyInput({ ...formFromPolicy(base), level: "account", accountId: ACCOUNT }, [base], base);
  assert.equal(moved.ok, false);
});
