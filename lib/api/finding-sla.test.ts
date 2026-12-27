import test from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FindingDue } from "@/lib/product/FindingDue";
import { ApiError } from "./client";
import { validateFinding } from "./current-findings";
import {
  fetchSlaPolicy,
  planSlaPolicyUpdate,
  saveSlaPolicy,
  slaDraft,
  slaDraftDays,
  slaPolicyErrorText,
  validateSla,
  validateSlaPolicy,
  type FindingSla,
  type SlaPolicy,
} from "./finding-sla";

const days = { critical: 1, high: 10, medium: 30, low: null, informational: null };
const policy: SlaPolicy = { version: 2, days, updatedAt: "2026-12-20T10:00:00Z" };
const sla = (over: Partial<FindingSla> = {}): FindingSla => ({ status: "overdue", dueDate: "2027-01-05", source: "policy", daysOverdue: 3, ...over });
const due = (s: FindingSla | null, date: string | null = null) =>
  renderToStaticMarkup(React.createElement(FindingDue, {
    sla: s, ownership: { owner: null, due_date: date, overdue: false, note: "", version: 1, updated_at: "" },
  }));

test("each status is said in words, with the date and where it comes from", () => {
  for (const [s, words] of [
    [sla(), ["Overdue by 3 days", "05 Jan 2027", "From your deadlines"]],
    [sla({ daysOverdue: 1, source: "manual" }), ["Overdue by 1 day<", "Set by hand"]],
    [sla({ status: "due_soon", daysOverdue: 0 }), ["Due soon"]],
    [sla({ status: "on_time", daysOverdue: 0 }), ["On time"]],
    [sla({ status: "paused", daysOverdue: 0 }), ["Paused: risk accepted", "05 Jan 2027"]],
  ] as [FindingSla, string[]][]) {
    for (const w of words) assert.ok(due(s).includes(w), `${s.status}: ${w}`);
  }
});

test("an unreadable deadline is not assessed, never on time or overdue", () => {
  const html = due(sla({ status: "not_assessed", dueDate: null, source: "", daysOverdue: 0 }));
  assert.match(html, /Not assessed/);
  assert.match(html, /could not be read/);
  assert.doesNotMatch(html, /On time|Overdue|Due soon/);
});

test("without a status only the hand-set date is shown", () => {
  assert.match(due(null, "2027-01-05"), /05 Jan 2027/);
  assert.match(due(null), /No due date/);
  assert.doesNotMatch(due(null, "2020-01-05"), /On time|Overdue|Due soon/);
});

test("a finding's deadline is shape-checked; absent means none", () => {
  const finding = (s: unknown) => ({
    id: "f", account: { id: "a", ref: "r" }, checkId: "c", severity: "high", status: "open", lastAssessment: "FAIL",
    resource: { id: "r" }, firstSeenAt: "2026-12-01T00:00:00Z", lastSeenAt: "2026-12-02T00:00:00Z", sla: s,
  });
  for (const ok of [undefined, null, sla(), sla({ status: "not_assessed", dueDate: null, source: "" })]) assert.equal(validateFinding(finding(ok)), null);
  for (const bad of [{}, "x", sla({ status: "fine" as never }), sla({ dueDate: null }), sla({ source: "" })]) {
    assert.ok(validateSla(bad), JSON.stringify(bad));
    assert.ok(validateFinding(finding(bad)));
  }
});

test("only a complete policy with days in range is read or sent, with only the known fields", () => {
  assert.equal(validateSlaPolicy(policy), null);
  const plan = planSlaPolicyUpdate({ ...policy, tenant_id: "other" });
  assert.ok(plan.ok);
  if (plan.ok) assert.deepEqual(JSON.parse(plan.body), { version: 2, days });
  for (const bad of [null, {}, { version: -1, days }, { version: 1, days: { critical: 1 } }, { version: 1, days: { ...days, urgent: 1 } }]) {
    assert.equal(planSlaPolicyUpdate(bad).ok, false, JSON.stringify(bad));
  }
  for (const high of [0, 366, 1.5, "10", undefined]) assert.equal(planSlaPolicyUpdate({ version: 1, days: { ...days, high } }).ok, false, String(high));
});

test("the form keeps empty as no deadline and refuses anything that is not whole days", () => {
  const draft = slaDraft(policy);
  assert.equal(draft.low, "");
  assert.deepEqual(slaDraftDays(draft), days);
  assert.equal(slaDraftDays({ ...draft, low: " 90 " })?.low, 90);
  for (const high of ["0", "366", "1.5", "-1", "ten", "1e2"]) assert.equal(slaDraftDays({ ...draft, high }), null, high);
});

test("reading and saving use the API's answer; an incomplete one is an error", async () => {
  const calls: [string, string | undefined, unknown][] = [];
  let answer: unknown = policy;
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([String(input), init?.method, init?.body ? JSON.parse(init.body as string) : null]);
    return Response.json(answer);
  }) as typeof fetch;
  assert.deepEqual(await fetchSlaPolicy(), policy);
  assert.deepEqual(await saveSlaPolicy(2, days), policy);
  assert.deepEqual(calls[1], ["/api/findings/sla-policy", "PUT", { version: 2, days }]);
  answer = {};
  await assert.rejects(fetchSlaPolicy());
  await assert.rejects(saveSlaPolicy(2, days));
});

test("each refusal has its own words; an unknown outcome is never called saved or unsaved", () => {
  assert.match(slaPolicyErrorText(new ApiError(409, "x", "version_conflict")), /Someone else/);
  assert.match(slaPolicyErrorText(new ApiError(403, "x", "mfa_required")), /two-step/);
  assert.match(slaPolicyErrorText(new ApiError(403, "x", "organisation_admin_only")), /administrator/);
  assert.match(slaPolicyErrorText(new ApiError(502, "x")), /could not confirm/);
});
