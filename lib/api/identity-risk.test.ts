import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryCount, categoryNote, emptyRisksText, parseIdentityRisks } from "./identity-risk";

const risk = {
  finding_id: "f1",
  check_id: "iam_root_mfa_enabled", title: "Root account has no MFA", severity: "CRITICAL", resource_ref: "arn:aws:iam::••••9012:user/team/example-user",
  account_ref: "••••9012", connection_id: "c1", category: "mfa_gap",
};
const checks = (withResult: number) => ({
  privilege_escalation: { total: 2, with_result: withResult }, mfa_gap: { total: 2, with_result: withResult },
  stale_credentials: { total: 2, with_result: withResult }, trust_exposure: { total: 2, with_result: withResult },
});
const none = { privilege_escalation: 0, mfa_gap: 0, stale_credentials: 0, trust_exposure: 0, other: 0 };
const body = (over: object = {}) => ({
  findings: [risk], categories: { ...none, mfa_gap: 1 }, category_checks: checks(2), count: 1, excepted: 0, truncated: false, assessed: true,
  accounts_assessed: 1, accounts_total: 1, as_of: "2026-01-02T00:00:00Z", ...over,
});

test("risks are read from the wire and a resource is shown by its name only", () => {
  const r = parseIdentityRisks(body());
  assert.deepEqual(r.risks, [{ id: "f1", checkId: "iam_root_mfa_enabled", title: "Root account has no MFA", severity: "critical", resource: "example-user",
    connectionId: "c1", accountRef: "••••9012", category: "mfa_gap" }]);
  assert.equal(r.total, 1);
  assert.equal(r.categories.find((c) => c.category === "mfa_gap")?.found, 1);
});

test("a list cut short is read: the counts are of all risks", () => {
  assert.equal(parseIdentityRisks(body({ count: 400, categories: { ...none, mfa_gap: 400 }, truncated: true })).total, 400);
});

test("an unreadable answer is an error, never an empty list", () => {
  for (const bad of [null, {}, body({ findings: null }), body({ count: "1" }), body({ count: -1 }), body({ count: 0 }), body({ accounts_total: 0 }), body({ findings: [{ ...risk, finding_id: "" }] }), body({ excepted: undefined }), body({ categories: undefined }),
    body({ category_checks: undefined }), body({ as_of: undefined }), body({ findings: [{ ...risk, category: "new" }] }),
    body({ findings: [{ ...risk, title: "  " }] }),
    // Answers that contradict themselves: counts without an account, and categories that do not add up to the count.
    body({ findings: [], categories: none, count: 0, excepted: 1, accounts_total: 0 }), body({ findings: [], accounts_total: 0 }),
    body({ count: 2 }), body({ categories: none }), body({ categories: { ...none, other: 1 } }),
    body({ findings: [{ ...risk, severity: "" }] }), body({ findings: [{ ...risk, connection_id: undefined }] })]) {
    assert.throws(() => parseIdentityRisks(bad));
  }
});

test("a zero says which checks stand behind it, and is not a number when none do", () => {
  const c = (found: number, withResult: number) => ({ category: "mfa_gap" as const, found, checks: { total: 5, withResult } });
  assert.equal(categoryCount(c(0, 0)), "Not assessed");
  assert.equal(categoryCount(c(3, 0)), "3");
  assert.equal(categoryCount(c(0, 1)), "0");
  assert.match(categoryNote(c(0, 0), 1) ?? "", /not assessed/i);
  assert.match(categoryNote(c(3, 0), 1) ?? "", /there may be more/);
  assert.match(categoryNote(c(0, 4), 2) ?? "", /4 of 5 checks gave a full result in every account, so there may be more/);
  assert.equal(categoryNote(c(0, 5), 1), "All 5 checks gave a result.");
  assert.equal(categoryNote({ category: "other", found: 0, checks: null }, 1), null);
});

test("an empty list is an all-clear only when every account and check gave a result", () => {
  const empty = (over: object) => emptyRisksText(parseIdentityRisks(body({ findings: [], categories: none, count: 0, ...over })));
  assert.match(empty({ accounts_total: 0, accounts_assessed: 0, as_of: null }).title, /no connected AWS accounts/i);
  assert.match(empty({ accounts_assessed: 0, as_of: null }).title, /not been assessed/i);
  assert.match(empty({ accounts_total: 2 }).description, /does not mean/i);
  assert.match(empty({ category_checks: checks(1) }).description, /does not mean/i);
  assert.match(empty({ excepted: 1 }).description, /approved exception/i);
  assert.match(empty({}).description, /none failed/i);
});
