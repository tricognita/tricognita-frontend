import test from "node:test";
import assert from "node:assert/strict";
import type { ApiFinding, ApiFindingStatus, FindingsPage } from "./current-findings";
import { fetchLegacyFindings, LEGACY_OPEN_CAP, LEGACY_PAGE_LIMIT, openAt, toLegacyFinding } from "./legacy-findings";

const api = (over: Partial<ApiFinding> = {}): ApiFinding => ({
  id: "6f1c2c1e-0000-4000-8000-000000000001",
  account: { id: "acc-1", ref: "••••9012" },
  checkId: "s3_bucket_public_access",
  controlId: "TC-S3-01",
  severity: "critical",
  status: "open",
  lastAssessment: "FAIL",
  notAssessedReason: null,
  resource: { id: "res-0123456789ab", label: "my-bucket", type: "s3_bucket", region: "us-east-1" },
  title: "Bucket is public",
  reason: "Block public access is off",
  remediation: { text: "Turn on block public access" },
  frameworks: ["CIS-AWS-2.1.5"],
  engine: "prowler",
  firstSeenAt: "2026-12-18T10:00:00Z",
  lastSeenAt: "2026-12-20T10:00:00Z",
  fixedAt: null,
  lastScanId: "scan-1",
  evidenceId: null,
  exception: null,
  ...over,
});

const counts = { open: 0, fixed: 0, not_assessed: 0, excepted: 0 };
const page = (findings: ApiFinding[], nextCursor: string | null = null, c = counts): FindingsPage => ({
  findings, nextCursor, counts: c, basis: { source: "current_findings", asOf: "2026-12-20T11:00:00Z" },
});

test("maps a persisted finding to the legacy shape without inventing a risk score", () => {
  const f = toLegacyFinding(api())!;
  assert.equal(f.id, api().id);
  assert.equal(f.rule_id, "s3_bucket_public_access");
  assert.equal(f.resource_id, "my-bucket", "the masked label, never a raw ARN");
  assert.equal(f.severity, "CRITICAL");
  assert.equal(f.status, "OPEN");
  assert.equal(f.risk_score, null);
  assert.equal(f.created_at, "2026-12-18T10:00:00Z");
  assert.deepEqual(f.frameworks.length > 0, true);
});

test("statuses: open → OPEN, fixed → RESOLVED, excepted → SUPPRESSED, not_assessed left out", () => {
  const st = (status: ApiFindingStatus) => toLegacyFinding(api({ status }))?.status ?? null;
  assert.equal(st("open"), "OPEN");
  assert.equal(st("fixed"), "RESOLVED");
  assert.equal(st("excepted"), "SUPPRESSED");
  assert.equal(st("not_assessed"), null);
  const info = toLegacyFinding(api({ severity: "informational" }))!;
  assert.equal(info.severity, "LOW");
  assert.ok(info.severity_rank > toLegacyFinding(api({ severity: "low" }))!.severity_rank);
});

test("fetchLegacyFindings reads every status, follows cursors, and takes totals from the API counts", async () => {
  const calls: string[] = [];
  const c = { open: 3, fixed: 1, not_assessed: 4, excepted: 1 };
  const fetchPage = async (q: { status: ApiFindingStatus; cursor?: string }) => {
    calls.push(`${q.status}:${q.cursor ?? ""}`);
    if (q.status === "open" && !q.cursor) return page([api({ id: "a" }), api({ id: "b", severity: "high" })], "c1", c);
    if (q.status === "open") return page([api({ id: "c", severity: "high" })], null, c);
    if (q.status === "fixed") return page([api({ id: "d", status: "fixed", severity: "medium" })], null, c);
    return page([api({ id: "e", status: "excepted", severity: "low" })], null, c);
  };
  const r = await fetchLegacyFindings(fetchPage);
  assert.deepEqual(calls, ["open:", "open:c1", "fixed:", "excepted:"]);
  assert.deepEqual(r.findings.map((f) => f.id), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(r.summary, { total: 5, critical: 1, high: 2, medium: 1, low: 1, open: 3, resolved: 1, suppressed: 1 });
  assert.equal(r.truncated, false);
  assert.equal(r.source, "current_findings");
  assert.deepEqual(openAt(r.findings, "HIGH").map((f) => f.id), ["b", "c"]);
  assert.deepEqual(openAt(r.findings, "CRITICAL").map((f) => f.id), ["a"]);
});

test("stops at the open cap and says the list is truncated", async () => {
  let n = 0;
  const fetchPage = async (q: { status: ApiFindingStatus }) => {
    if (q.status !== "open") return page([]);
    const rows = Array.from({ length: LEGACY_PAGE_LIMIT }, (_, i) => api({ id: `o${n}-${i}` }));
    n++;
    return page(rows, `c${n}`, { open: 5000, fixed: 0, not_assessed: 0, excepted: 0 });
  };
  const r = await fetchLegacyFindings(fetchPage);
  assert.equal(r.truncated, true);
  assert.equal(r.findings.length, LEGACY_OPEN_CAP);
  assert.equal(r.summary.open, 5000, "the API total, not the rows read");
});

test("an API failure is an error, never an empty list", async () => {
  await assert.rejects(fetchLegacyFindings(async () => { throw new Error("502"); }));
});
