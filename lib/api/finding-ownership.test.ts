import test from "node:test";
import assert from "node:assert/strict";
import { buildFindingsQuery, fetchFindingsPage, saveOwnership, validateFinding } from "./current-findings";
import {
  KEEP_OWNER,
  fetchAssignees,
  formatDueDate,
  initialDraft,
  ownerLabel,
  ownershipErrorText,
  ownershipUpdate,
  planOwnershipUpdate,
  validateOwnership,
  type FindingOwnership,
} from "./finding-ownership";
import { ApiError } from "./client";

const ID = "11111111-2222-4333-8444-555555555555";
const own = (over: Partial<FindingOwnership> = {}): FindingOwnership => ({
  owner: { id: "u-1", name: "Person One" }, due_date: "2027-01-05", overdue: false, note: "n", version: 3, updated_at: "2026-12-20T10:00:00Z", ...over,
});
const finding = (ownership: unknown) => ({
  id: ID, account: { id: "a1", ref: "aws:****1234" }, checkId: "c", controlId: null, severity: "high", status: "open", lastAssessment: "FAIL",
  resource: { id: "r1", label: "x", type: "t", region: "r" }, title: "T", reason: "", engine: "e",
  firstSeenAt: "2026-12-01T00:00:00Z", lastSeenAt: "2026-12-18T00:00:00Z", exception: null, ownership,
});

test("the owner and overdue filters are validated and passed through", () => {
  for (const q of ["owner=me", "owner=none", "owner=u-1%40example.test", "overdue=true"]) {
    const r = buildFindingsQuery(new URLSearchParams(q));
    assert.ok(r.ok, q);
    if (r.ok) assert.equal(r.query, q);
  }
  for (const q of ["overdue=false", "overdue=1", "overdue=", `owner=${"x".repeat(201)}`, "owner=a%00b"]) {
    assert.equal(buildFindingsQuery(new URLSearchParams(q)).ok, false, q);
  }
});

test("the page request names the owner and overdue filters", async () => {
  const calls: string[] = [];
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return Response.json({ findings: [], nextCursor: null, counts: { open: 0, fixed: 0, not_assessed: 0, excepted: 0 }, basis: { source: "s", asOf: null } });
  }) as typeof fetch;
  await fetchFindingsPage({ owner: "me", overdue: true });
  assert.equal(calls[0], "/api/findings?owner=me&overdue=true");
});

test("ownership in a finding is shape-checked; absent means none", () => {
  for (const ok of [undefined, null, own(), own({ owner: null, owner_inactive: true, due_date: null })]) {
    assert.equal(validateFinding(finding(ok)), null);
  }
  for (const bad of [{}, own({ version: undefined as never }), own({ owner: { id: 1 } as never }), own({ overdue: "no" as never }), "x"]) {
    assert.ok(validateFinding(finding(bad)), JSON.stringify(bad));
    assert.ok(validateOwnership(bad));
  }
});

test("only a well-formed update is planned, with only the known fields", () => {
  const good = { owner_id: "u-1", due_date: "2027-01-05", note: "n", version: 0 };
  const plan = planOwnershipUpdate(ID, { ...good, tenant_id: "other" });
  assert.ok(plan.ok);
  if (plan.ok) {
    assert.equal(plan.path, `/api/findings/${ID}/ownership`);
    assert.deepEqual(JSON.parse(plan.body), good);
  }
  assert.ok(planOwnershipUpdate(ID, { owner_id: null, due_date: null, note: "", version: 2, keep_owner: true }).ok);
  assert.equal(planOwnershipUpdate("nope", good).ok, false);
  for (const bad of [
    null, [], {}, { ...good, version: -1 }, { ...good, version: 1.5 }, { ...good, version: "1" }, { ...good, owner_id: "" }, { ...good, owner_id: 3 },
    { ...good, due_date: "5 Jan" }, { ...good, note: 4 }, { ...good, keep_owner: true }, { ...good, keep_owner: "yes" },
  ]) {
    assert.equal(planOwnershipUpdate(ID, bad).ok, false, JSON.stringify(bad));
  }
});

test("the form keeps an inactive owner unless the person chooses otherwise", () => {
  const inactive = own({ owner: null, owner_inactive: true });
  const d = initialDraft(inactive);
  assert.equal(d.owner, KEEP_OWNER);
  assert.deepEqual(ownershipUpdate(inactive, d), { owner_id: null, keep_owner: true, due_date: "2027-01-05", note: "n", version: 3 });
  assert.deepEqual(ownershipUpdate(inactive, { ...d, owner: "" }), { owner_id: null, due_date: "2027-01-05", note: "n", version: 3 });
  assert.deepEqual(ownershipUpdate(inactive, { ...d, owner: "u-2" }), { owner_id: "u-2", due_date: "2027-01-05", note: "n", version: 3 });
  assert.equal(initialDraft(own()).owner, "u-1");
  assert.deepEqual(ownershipUpdate(null, initialDraft(null)), { owner_id: null, due_date: null, note: "", version: 0 });
});

test("labels and dates", () => {
  assert.equal(ownerLabel(null), "Unassigned");
  assert.equal(ownerLabel(own({ owner: null })), "Unassigned");
  assert.equal(ownerLabel(own({ owner: null, owner_inactive: true })), "Owner no longer active");
  assert.equal(ownerLabel(own()), "Person One");
  assert.equal(ownerLabel(own({ owner: { id: "u", name: "" } })), "Unnamed user");
  // A due date is a calendar date: it must not move with the viewer's time zone.
  assert.equal(formatDueDate("2027-01-05"), "05 Jan 2027");
  assert.equal(formatDueDate(null), "No due date");
});

test("refusals are plain sentences without codes", () => {
  for (const [status, code] of [[409, "version_conflict"], [400, "invalid_owner"], [400, "invalid_due_date"], [400, "invalid_note"], [503, "backend_error"], [403, "forbidden"], [404, "x"], [0, "x"]] as const) {
    const text = ownershipErrorText(new ApiError(status, `assignment failed: ${code}`));
    assert.doesNotMatch(text, /_/, code);
    assert.match(text, /\.$/, code);
  }
  assert.match(ownershipErrorText(new ApiError(409, "x")), /[Ss]omeone else/);
  assert.match(ownershipErrorText(new ApiError(400, "x: invalid_owner")), /person/);
  assert.match(ownershipErrorText(new ApiError(400, "not accepted", "invalid_owner")), /person/);
  assert.match(ownershipErrorText(new ApiError(502, "x")), /Reload/);
});

test("assignees and saving go through the BFF; a malformed answer is an error", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let answer: unknown = { assignees: [{ id: "u-1", name: "Person One" }] };
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return Response.json(answer);
  }) as typeof fetch;
  assert.deepEqual(await fetchAssignees(), [{ id: "u-1", name: "Person One" }]);
  assert.equal(calls[0].url, "/api/findings/assignees");
  answer = finding(own());
  const saved = await saveOwnership(ID, ownershipUpdate(null, initialDraft(null)));
  assert.equal(saved.ownership?.version, 3);
  assert.equal(calls[1].url, `/api/findings/${ID}/ownership`);
  assert.equal(calls[1].init?.method, "PUT");
  answer = {};
  await assert.rejects(fetchAssignees());
  await assert.rejects(saveOwnership(ID, ownershipUpdate(null, initialDraft(null))));
});
