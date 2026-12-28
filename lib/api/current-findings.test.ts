import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFindingsQuery,
  describeEmptyFindingsState,
  describeFindingState,
  fetchFindingsPage,
  planFindingRequest,
  planFindingsRequest,
  remediationLines,
  validateFinding,
  validateFindingsPage,
  type ApiFinding,
} from "./current-findings";

const ID = "11111111-2222-4333-8444-555555555555";
const finding = (over: Record<string, unknown> = {}) => ({
  id: ID,
  account: { id: "a1", ref: "aws:****1234" },
  checkId: "iam_root_mfa_enabled",
  controlId: "TC-IAM-01",
  severity: "high",
  status: "open",
  lastAssessment: "FAIL",
  notAssessedReason: null,
  resource: { id: "r1", label: "root", type: "AwsAccount", region: "global" },
  title: "Root MFA",
  reason: "",
  remediation: "Enable MFA",
  frameworks: ["CIS 1.5"],
  engine: "tricognita-native",
  firstSeenAt: "2026-12-01T00:00:00Z",
  lastSeenAt: "2026-12-18T00:00:00Z",
  fixedAt: null,
  lastScanId: ID,
  evidenceId: null,
  exception: null,
  ...over,
});
const page = (findings: unknown[] = [finding()]) => ({
  findings,
  nextCursor: null,
  counts: { open: 1, fixed: 0, not_assessed: 0, excepted: 0 },
  basis: { source: "current_findings", asOf: "2026-12-19T00:00:00Z" },
});

test("query whitelist keeps contract params and drops the rest", () => {
  const r = buildFindingsQuery(new URLSearchParams("status=OPEN&severity=High&severity=low&bogus=1&engine=x&limit=20&q= abc "));
  assert.ok(r.ok);
  if (r.ok) {
    const p = new URLSearchParams(r.query);
    assert.equal(p.get("status"), "open");
    assert.deepEqual(p.getAll("severity"), ["high", "low"]);
    assert.equal(p.get("q"), "abc");
    assert.equal(p.get("limit"), "20");
    assert.equal(p.has("bogus"), false);
  }
});

test("query whitelist refuses invalid values", () => {
  for (const q of ["status=nope", "severity=urgent", "limit=0", "limit=201", "limit=x", `q=${"a".repeat(101)}`, "cloud_account_id=a b", "cursor=%3Cscript%3E"]) {
    assert.equal(buildFindingsQuery(new URLSearchParams(q)).ok, false, q);
  }
});

test("validation rejects malformed upstream bodies", () => {
  assert.equal(validateFindingsPage(page()), null);
  assert.ok(validateFindingsPage({}));
  assert.ok(validateFindingsPage({ ...page(), counts: { open: 1 } }));
  assert.ok(validateFindingsPage(page([finding({ status: "weird" })])));
  assert.ok(validateFindingsPage(page([{ id: "x" }])));
  assert.ok(validateFinding(finding({ status: "excepted", exception: null })));
  assert.equal(validateFinding(finding({ status: "excepted", exception: { id: "e", expiresAt: "2027-01-01T00:00:00Z" } })), null);
});

test("display mapping: not assessed, excepted, fixed, open", () => {
  const na = describeFindingState(finding({ status: "not_assessed", lastAssessment: "NOT_ASSESSED", notAssessedReason: "missing permission: iam:GetCredentialReport" }) as unknown as ApiFinding);
  assert.equal(na.note, "Not assessed: missing permission: iam:GetCredentialReport");
  assert.equal(na.notPassing, true);
  assert.notEqual(na.tone, "success");
  const ex = describeFindingState(finding({ status: "excepted", exception: { id: "e", expiresAt: "2027-01-01T00:00:00Z" } }) as unknown as ApiFinding);
  assert.match(ex.note ?? "", /2027-01-01/);
  const fx = describeFindingState(finding({ status: "fixed", fixedAt: "2026-12-10T00:00:00Z", lastAssessment: "PASS" }) as unknown as ApiFinding);
  assert.equal(fx.tone, "success");
  const open = describeFindingState(finding({ lastAssessment: "ERROR", notAssessedReason: "throttled" }) as unknown as ApiFinding);
  assert.equal(open.label, "Open");
  assert.match(open.note ?? "", /Not assessed: throttled/);
  assert.equal(open.notPassing, true);
  assert.equal(describeFindingState(finding({ status: "not_assessed", notAssessedReason: null }) as unknown as ApiFinding).note, "Not assessed: no reason recorded");
});

test("remediation lines accept string, list and object shapes", () => {
  assert.deepEqual(remediationLines("a"), ["a"]);
  assert.deepEqual(remediationLines(["a", { text: "b" }]), ["a", "b"]);
  assert.deepEqual(remediationLines(null), []);
});

test("fetchFindingsPage makes exactly one request", async () => {
  const calls: string[] = [];
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify(page()), { status: 200 });
  }) as typeof fetch;
  const got = await fetchFindingsPage({ status: "fixed" });
  assert.equal(calls.length, 1);
  assert.equal(got.findings.length, 1);
  assert.match(calls[0], /^\/api\/findings\?status=fixed$/);
});

test("a malformed or failed answer is an error, never an empty list", async () => {
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => new Response(JSON.stringify({ findings: [] }), { status: 200 })) as typeof fetch;
  await assert.rejects(fetchFindingsPage());
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => new Response("{}", { status: 502 })) as typeof fetch;
  await assert.rejects(fetchFindingsPage());
});

// ── BFF decisions (the route files only bind these to callUpstream) ────────
test("BFF plans: findings list forwards only whitelisted params", () => {
  const p = planFindingsRequest("http://x/api/findings?status=open&evil=1&limit=5");
  assert.deepEqual(p, { ok: true, path: "/api/findings?status=open&limit=5" });
  assert.deepEqual(planFindingsRequest("http://x/api/findings"), { ok: true, path: "/api/findings" });
  const bad = planFindingsRequest("http://x/api/findings?severity=zzz");
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.status, 400);
});

test("BFF plans: finding id must be a uuid, else 404 with no upstream call", () => {
  assert.equal(planFindingRequest("../x").ok, false);
  assert.equal(planFindingRequest("a/b").ok, false);
  assert.deepEqual(planFindingRequest(ID), { ok: true, path: `/api/findings/${ID}` });
});

test("an organisation without a finished scan gets an empty page, not an error", () => {
  const page = { findings: [], nextCursor: null, counts: { open: 0, fixed: 0, not_assessed: 0, excepted: 0 }, basis: { source: "current_findings", asOf: null } };
  assert.equal(validateFindingsPage(page), null);
  assert.equal(validateFindingsPage({ ...page, basis: undefined }), "missing basis");
});

test("empty findings state never implies a clean result when unscanned or not assessed", () => {
  const unscanned = describeEmptyFindingsState({
    status: "open",
    isFiltered: false,
    counts: { open: 0, fixed: 0, not_assessed: 0, excepted: 0 },
    asOf: null,
  });
  assert.equal(unscanned.title, "No open findings yet");
  assert.match(unscanned.description, /no scan has completed/i);
  assert.match(unscanned.description, /not a clean result/i);

  const singleNotAssessed = describeEmptyFindingsState({
    status: "open",
    isFiltered: false,
    counts: { open: 0, fixed: 2, not_assessed: 1, excepted: 0 },
    asOf: "2026-12-19T00:00:00Z",
  });
  assert.equal(singleNotAssessed.title, "No open findings");
  assert.match(singleNotAssessed.description, /1 finding is not assessed/i);
  assert.match(singleNotAssessed.description, /not a clean result/i);

  const manyNotAssessed = describeEmptyFindingsState({
    status: "open",
    isFiltered: false,
    counts: { open: 0, fixed: 0, not_assessed: 3, excepted: 0 },
    asOf: "2026-12-19T00:00:00Z",
  });
  assert.match(manyNotAssessed.description, /3 findings are not assessed/i);

  const filtered = describeEmptyFindingsState({
    status: "open",
    isFiltered: true,
    counts: { open: 0, fixed: 0, not_assessed: 3, excepted: 0 },
    asOf: null,
  });
  assert.equal(filtered.title, "No findings match these filters");

  const clean = describeEmptyFindingsState({
    status: "open",
    isFiltered: false,
    counts: { open: 0, fixed: 5, not_assessed: 0, excepted: 0 },
    asOf: "2026-12-19T00:00:00Z",
  });
  assert.equal(clean.title, "No open findings");
  assert.doesNotMatch(clean.description, /not a clean result/i);
});
