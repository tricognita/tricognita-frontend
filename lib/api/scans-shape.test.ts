import test from "node:test";
import assert from "node:assert/strict";
import { checkCreateBody, shapeScanList } from "./scans";

test("GET /api/scans is shaped per role: no person, scope or raw error for viewer-like roles; numbers masked for all", () => {
  const raw = {
    scans: [{
      id: "s1", status: "failed", engine: "prowler", created_at: "2026-12-20T00:00:00Z", summary: { fail: 1 },
      requested_by: "ops@example.invalid", scope_snapshot: { regions: ["us-east-1"] }, controls: [{ id: "c" }],
      permission_warnings: ["AccessDenied on arn:aws:iam::123456789012:role/X"], checks: ["a", "b"],
      account_label: "prod 123456789012",
      error: "AccessDenied: arn:aws:s3:::bucket in account 123456789012",
    }],
  };
  for (const role of ["VIEWER", "CLIENT", "AUDITOR"]) {
    const s = (shapeScanList(raw, role) as { scans: Record<string, unknown>[] }).scans[0];
    const text = JSON.stringify(s);
    assert.ok(!("requested_by" in s) && !("scope_snapshot" in s) && !("controls" in s) && !("permission_warnings" in s), role);
    assert.ok(!text.includes("123456789012") && !text.includes("arn:aws") && !text.includes("example.invalid"), `${role}: ${text}`);
    assert.equal(s.checks_count, 2);
    assert.equal(s.account_label, "prod ••••9012");
  }
  for (const role of ["ADMIN", "SECOPS"]) {
    const s = (shapeScanList(raw, role) as { scans: Record<string, unknown>[] }).scans[0];
    const text = JSON.stringify(s);
    assert.equal(s.requested_by, "ops@example.invalid", role);
    assert.ok(!("scope_snapshot" in s) && !text.includes("123456789012") && !text.includes("arn:aws"), `${role}: ${text}`);
    assert.match(String(s.error), /AccessDenied: \[resource\] in account ••••9012/);
  }
  assert.deepEqual(shapeScanList([], "VIEWER"), []);
  // one scan (GET /api/scans/{id}) is shaped by the same rule
  const one = shapeScanList(raw.scans[0], "VIEWER") as Record<string, unknown>;
  assert.equal(one.id, "s1");
  assert.ok(!("requested_by" in one) && !JSON.stringify(one).includes("123456789012"));
});

test("a scan request may leave the engine out (the server chooses); a malformed engine is still refused", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  assert.deepEqual(checkCreateBody(JSON.stringify({ cloud_account_id: id, provider: "aws" })), {
    ok: true,
    value: JSON.stringify({ cloud_account_id: id, provider: "aws" }),
  });
  assert.deepEqual(checkCreateBody(JSON.stringify({ cloud_account_id: id, provider: "aws", engine: 5 })), { ok: false, error: "invalid_engine" });
});
