import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyProblemsText,
  planProblemsRequest,
  priorityNotKnownText,
  priorityReasonText,
  problemHref,
  problemSourceDisplay,
  problemsPath,
  validateProblems,
  type ProblemsPage,
} from "./problems";

const ID = "11111111-1111-4111-8111-111111111111";
const PAGE: ProblemsPage = {
  problems: [
    {
      source: "cloud", id: ID, link_kind: "finding", link_id: ID, title: "Bucket is public", severity: "high",
      resource: "EXAMPLE_bucket", connection_id: ID, first_seen_at: "2026-12-26T00:00:00Z", last_seen_at: "2026-12-27T00:00:00Z",
      rule_id: "s3_bucket_public_access", simulated: null,
      priority: { score: 425, tier: 2, reasons: ["sev_high", "internet_reachable"], not_known: ["privileged_identity"] },
    },
  ],
  next_cursor: null,
  counts: { total: 1, deduplicated_removed: 0, filtered_total: 1, by_source: { cloud: 1 }, by_severity: { high: 1 } },
  sources: [{ source: "cloud", state: "assessed", open_count: 1 }],
  truncated: false,
};

test("a complete answer passes and an incomplete one is refused", () => {
  assert.equal(validateProblems(PAGE), null);
  assert.equal(validateProblems({ ...PAGE, problems: [] }), null);
  const p = PAGE.problems[0];
  for (const bad of [
    null, [], {},
    { ...PAGE, problems: null },
    { ...PAGE, problems: [{ ...p, id: "" }] },
    { ...PAGE, problems: [{ ...p, priority: undefined }] },
    { ...PAGE, problems: [{ ...p, simulated: undefined }] },
    { ...PAGE, next_cursor: undefined },
    { ...PAGE, counts: { ...PAGE.counts, total: -1 } },
    { ...PAGE, sources: [] },
    { ...PAGE, sources: [{ source: "cloud", open_count: 0 }] },
    { ...PAGE, truncated: undefined },
  ]) {
    assert.notEqual(validateProblems(bad), null, JSON.stringify(bad)?.slice(0, 120));
  }
});

test("only known filters are forwarded and bad values are refused", () => {
  assert.deepEqual(planProblemsRequest(""), { ok: true, path: "/api/cloud/problems" });
  assert.deepEqual(planProblemsRequest(`?source=Cloud&source=code&severity=high&connection_id=${ID}&limit=20&cursor=abc_-1&tenant_id=x`), {
    ok: true,
    path: `/api/cloud/problems?source=cloud&source=code&severity=high&connection_id=${ID}&limit=20&cursor=abc_-1`,
  });
  for (const q of ["?source=azure", "?severity=bad", "?connection_id=1", "?limit=0", "?limit=101", "?limit=1e1", "?cursor=a%2Fb"]) {
    assert.equal(planProblemsRequest(q).ok, false, q);
  }
  const path = problemsPath({ source: "threat", severity: null }, "next");
  assert.deepEqual(planProblemsRequest(path.slice(path.indexOf("?"))), { ok: true, path });
});

test("only a completely checked source is green", () => {
  assert.equal(problemSourceDisplay({ state: "assessed" }).intent, "success");
  for (const s of [{ state: "assessed", truncated: true }, { state: "partial" }, { state: "not_run" }, { state: "not_assessed" }, { state: "new_state" }]) {
    assert.notEqual(problemSourceDisplay(s).intent, "success", s.state);
  }
});

test("an empty list is an all-clear only when everything shown was checked", () => {
  const clear = "No open problems";
  assert.equal(emptyProblemsText(PAGE, {}).title, clear);
  const gap = { sources: [...PAGE.sources, { source: "threat", state: "not_run", open_count: 0 }], truncated: false };
  assert.match(emptyProblemsText(gap, {}).description, /not an all-clear.*Threats/);
  assert.equal(emptyProblemsText(gap, { source: "cloud" }).title, clear);
  assert.notEqual(emptyProblemsText({ ...PAGE, truncated: true }, {}).title, clear);
  assert.equal(emptyProblemsText(PAGE, { severity: "low" }).title, "No matching problems");
});

test("each problem opens its own page and unknown kinds get no link", () => {
  assert.equal(problemHref({ link_kind: "finding", link_id: ID }), `/dashboard/findings/${ID}`);
  assert.equal(problemHref({ link_kind: "vulnerability", link_id: ID }), `/dashboard/findings/${ID}`);
  assert.equal(problemHref({ link_kind: "code_scan", link_id: ID }), `/dashboard/code-security/${ID}`);
  assert.equal(problemHref({ link_kind: "threat_detection", link_id: ID }), `/dashboard/threats/${ID}`);
  assert.equal(problemHref({ link_kind: "k8s_finding" }), "/dashboard/kubernetes");
  assert.equal(problemHref({ link_kind: "finding" }), null);
  assert.equal(problemHref({ link_kind: "other", link_id: ID }), null);
  assert.equal(priorityReasonText("internet_reachable"), "can be reached from the internet");
  assert.equal(priorityNotKnownText("brand_new_fact"), "brand new fact");
});
