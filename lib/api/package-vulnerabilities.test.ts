import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyKind, epssText, priorityReason, validateVulnPage, vulnExportPath, vulnFilters, vulnPath, type VulnAccount, type VulnDetail } from "./package-vulnerabilities";

const unknown: VulnDetail = {
  id: "CVE-2026-0001", packages: [], exploit: { value: "unknown" }, kev: { value: "unknown" }, epss: { value: "unknown" },
  exposure: { value: "not_assessed" }, priority: 2, unknown: ["exploit", "kev", "epss", "exposure"],
};
const account = (state: VulnAccount["state"]): VulnAccount => ({ id: "a", ref: "", provider: "aws", state, reasons: [], scanned_at: null });

test("an empty list says none only when every account was read", () => {
  assert.equal(emptyKind([account("assessed")], false), "none");
  assert.equal(emptyKind([account("assessed"), account("not_assessed")], false), "not_assessed");
  assert.equal(emptyKind([account("partly")], true), "not_assessed");
  assert.equal(emptyKind([account("assessed")], true), "filtered");
  assert.equal(emptyKind([], false), "no_accounts");
});

test("what is unknown is said, and never shown as zero", () => {
  assert.equal(epssText({ value: "unknown" }), "Unknown");
  assert.equal(epssText({ value: "known", score: 0 }), "0%");
  assert.equal(epssText({ value: "known", score: 0.0004 }), "under 0.1%");
  assert.equal(epssText({ value: "known", score: 0.425 }), "42.5%");
  assert.equal(priorityReason(unknown, "high"), "High severity. Unknown: known exploit, CISA list, EPSS score, internet exposure.");
  assert.equal(
    priorityReason({ ...unknown, kev: { value: "yes" }, exposure: { value: "exposed" }, epss: { value: "known", score: 0.5 }, unknown: ["exploit"] }, "low"),
    "On the CISA list of exploited vulnerabilities, the resource is open to the internet, EPSS 50%, low severity. Unknown: known exploit.",
  );
});

test("the list and the file have the same filters", () => {
  const f = vulnFilters(new URLSearchParams("priority=1&severity=high&tenant=x&q=+&offset=9")).toString();
  assert.equal(f, "priority=1&severity=high");
  assert.equal(vulnPath(f, 50), "/api/cloud/package-vulnerabilities?priority=1&severity=high&limit=50&offset=50");
  assert.equal(vulnExportPath(f), "/api/cloud/package-vulnerabilities/export?priority=1&severity=high");
  assert.equal(vulnExportPath(""), "/api/cloud/package-vulnerabilities/export");
});

test("a page without its accounts or with a malformed row is refused", () => {
  const row = { id: "f", severity: "high", firstSeenAt: "2026-12-01T00:00:00Z", resource: {}, account: {}, sla: null, ownership: null, assigned: null, vulnerability: unknown };
  const page = { vulnerabilities: [row], total: 1, counts: {}, accounts: [account("assessed")], next: null };
  assert.equal(validateVulnPage(page), null);
  assert.ok(validateVulnPage({ ...page, accounts: undefined }));
  assert.ok(validateVulnPage({ ...page, vulnerabilities: [{ ...row, vulnerability: { ...unknown, epss: { value: "known", score: "0" } } }] }));
  assert.ok(validateVulnPage({ ...page, vulnerabilities: [{ ...row, vulnerability: undefined }] }));
  assert.ok(validateVulnPage({ ...page, vulnerabilities: [{ ...row, sla: { status: "nope" } }] }));
  assert.ok(validateVulnPage(null));
});
