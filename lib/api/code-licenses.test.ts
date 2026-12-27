import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "./client";
import {
  MAX_POLICY_IDS,
  countForFilter,
  findRefusedLicenseIds,
  licensePolicyError,
  parseLicenseListInput,
  planLicensePolicyUpdate,
  planSbomLicensesRequest,
  reasonText,
  validateLicensePolicy,
  validateSbomLicensesPage,
  verdictIntent,
  verdictLabel,
  type LicensePolicy,
  type SbomLicensesPage,
} from "./code-licenses";
import { AREA_LABEL, CODE_FINDING_AREAS, areaLabel } from "./code-scans";
import {
  LicensePolicyReadOnly,
  LicensePolicySummary,
  RefusedLicenseIdsAlert,
  SbomLicenseCounts,
  SbomLicensesTableView,
  SbomPolicyStatusNote,
} from "@/lib/product/CodeLicenses";

const ID = "11111111-1111-4111-8111-111111111111";

const policy = (over: Partial<LicensePolicy> = {}): LicensePolicy => ({
  version: 2,
  active: true,
  allowed: ["MIT"],
  forbidden: ["GPL-3.0-only"],
  review: ["LGPL-2.1-only"],
  updated_by: "admin@example.com",
  updated_at: "2026-12-20T10:00:00Z",
  ...over,
});

const sbomPage = (over: Partial<SbomLicensesPage> = {}): SbomLicensesPage => ({
  sbom_id: ID,
  sbom_name: "example-app",
  unread: 0,
  policy_version: 2,
  policy_active: true,
  status: "assessed",
  total: 2,
  counts: { allowed: 0, forbidden: 1, review: 0, unknown: 1 },
  components: [
    {
      seq: 1,
      name: "pkg-a",
      version: "1.0.0",
      type: "library",
      purl: "pkg:npm/pkg-a@1.0.0",
      ecosystem: "npm",
      license: "GPL-3.0-only",
      verdict: "forbidden",
      reason: "matched_forbidden",
    },
    {
      seq: 2,
      name: "<script>alert(1)</script>",
      version: "",
      type: "library",
      purl: "",
      ecosystem: "",
      license: "MIT WITH <img src=x>",
      verdict: "unknown",
      reason: "exception_not_assessed",
    },
  ],
  next_cursor: null,
  ...over,
});

test("code finding area includes dependency with label Dependencies and safe fallback", () => {
  assert.ok(CODE_FINDING_AREAS.includes("dependency"));
  assert.equal(AREA_LABEL.dependency, "Dependencies");
  assert.equal(areaLabel("dependency"), "Dependencies");
  assert.equal(areaLabel("something_new"), "Other");
});

test("policy and SBOM licence answers are strictly shape-checked", () => {
  assert.equal(validateLicensePolicy(policy()), null);
  assert.equal(validateLicensePolicy(policy({ version: 0, active: false, allowed: [], forbidden: [], review: [], updated_by: null, updated_at: null })), null);
  for (const bad of [null, {}, { version: -1, active: false, allowed: [], forbidden: [], review: [], updated_by: null, updated_at: null }]) {
    assert.notEqual(validateLicensePolicy(bad), null);
  }
  assert.equal(validateSbomLicensesPage(sbomPage()), null);
  assert.notEqual(validateSbomLicensesPage({ ...sbomPage(), status: "clean" }), null);
  assert.notEqual(validateSbomLicensesPage({ ...sbomPage(), components: [{ ...sbomPage().components[0], verdict: "ok" }] }), null);
});

test("list input parsing keeps expressions with spaces intact so the API can refuse them", () => {
  assert.deepEqual(parseLicenseListInput(" MIT\nApache-2.0, GPL-3.0-only\n\nMIT OR BSD-3-Clause "), [
    "MIT",
    "Apache-2.0",
    "GPL-3.0-only",
    "MIT OR BSD-3-Clause",
  ]);
});

test("request planners strip unknown fields and reject bad ids, filters and cursors", () => {
  const plan = planLicensePolicyUpdate({ version: 3, allowed: ["MIT"], forbidden: [], review: [], tenant_id: "other" });
  assert.ok(plan.ok);
  if (plan.ok) assert.deepEqual(JSON.parse(plan.body), { version: 3, allowed: ["MIT"], forbidden: [], review: [] });
  assert.equal(planLicensePolicyUpdate({ version: -1, allowed: [], forbidden: [], review: [] }).ok, false);
  assert.equal(planLicensePolicyUpdate({ version: 0, allowed: [123], forbidden: [], review: [] }).ok, false);

  const ok = planSbomLicensesRequest(ID, "http://bff.invalid/api/code/sboms/x/licenses?status=unknown&cursor=MQ&limit=50&extra=1");
  assert.ok(ok.ok);
  if (ok.ok) assert.equal(ok.path, `/api/code/sboms/${ID}/licenses?status=unknown&cursor=MQ&limit=50`);
  assert.equal(planSbomLicensesRequest("bad-id", "http://bff.invalid").ok, false);
  assert.equal(planSbomLicensesRequest(ID, "http://bff.invalid?status=safe").ok, false);
  assert.equal(planSbomLicensesRequest(ID, "http://bff.invalid?limit=201").ok, false);
  assert.equal(planSbomLicensesRequest(ID, "http://bff.invalid?cursor=" + "a".repeat(33)).ok, false);
});

test("refused identifiers, conflicts, MFA and unknown outcomes are explained clearly", () => {
  const invalid = findRefusedLicenseIds("invalid_license_id", {
    allowed: ["MIT", "MIT OR Apache-2.0", "NOASSERTION"],
    forbidden: ["AND", "bad$id"],
    review: ["a".repeat(129)],
  });
  assert.deepEqual(
    invalid.map((x) => [x.id, x.issue]),
    [
      ["MIT OR Apache-2.0", "invalid"],
      ["NOASSERTION", "reserved"],
      ["AND", "reserved"],
      ["bad$id", "invalid"],
      ["a".repeat(129), "invalid"],
    ],
  );

  const overlap = findRefusedLicenseIds("overlapping_license_id", {
    allowed: ["MIT"],
    forbidden: ["mit"],
    review: ["Apache-2.0"],
  });
  assert.equal(overlap.length, 1);
  assert.deepEqual(overlap[0].lists, ["allowed", "forbidden"]);

  const conflict = licensePolicyError(new ApiError(409, "x", "version_conflict"));
  assert.equal(conflict.conflict, true);
  assert.match(conflict.message, /Someone else/);

  const mfa = licensePolicyError(new ApiError(403, "x", "mfa_required"));
  assert.equal(mfa.mfaRequired, true);
  assert.match(mfa.message, /two-step verification/);

  const tooMany = licensePolicyError(new ApiError(400, "x", "too_many_license_ids"), {
    allowed: Array.from({ length: MAX_POLICY_IDS + 1 }, (_, i) => `MIT-${i}`),
    forbidden: [],
    review: [],
  });
  assert.deepEqual(tooMany.overflowLists, ["allowed"]);

  const unknownErr = licensePolicyError(new Error("network"));
  assert.match(unknownErr.message, /could not confirm/);
});

test("unknown verdicts and reasons are never shown as allowed", () => {
  assert.equal(verdictLabel("unknown"), "Unknown");
  assert.equal(verdictLabel("unexpected"), "Unknown");
  assert.equal(verdictIntent("unknown"), "neutral");
  assert.equal(verdictIntent("unexpected"), "neutral");
  assert.equal(reasonText("policy_off"), "No licence rules are set.");
  assert.equal(reasonText("missing"), "No licence is stated for this component.");
  assert.equal(reasonText("unknown_code"), "Reason not recognised.");
  assert.equal(countForFilter(sbomPage(), ""), 2);
  assert.equal(countForFilter(sbomPage(), "forbidden"), 1);
});

test("rendered views escape cloud text, show off state honestly and keep read-only free of controls", () => {
  const summaryHtml = renderToStaticMarkup(
    React.createElement(LicensePolicySummary, {
      policy: policy({ version: 0, active: false, allowed: [], forbidden: [], review: [], updated_by: null, updated_at: null }),
    }),
  );
  assert.match(summaryHtml, /Off/);
  assert.match(summaryHtml, /never as allowed/);

  const roHtml = renderToStaticMarkup(React.createElement(LicensePolicyReadOnly, { policy: policy() }));
  assert.doesNotMatch(roHtml, /<(textarea|input|button|select)/);
  assert.ok(roHtml.includes("GPL-3.0-only"));

  const alertHtml = renderToStaticMarkup(
    React.createElement(RefusedLicenseIdsAlert, {
      info: licensePolicyError(new ApiError(400, "x", "invalid_license_id"), {
        allowed: ["<script>bad</script>"],
        forbidden: [],
        review: [],
      }),
    }),
  );
  assert.ok(alertHtml.includes("&lt;script&gt;bad&lt;/script&gt;"));
  assert.ok(!alertHtml.includes("<script>"));

  const offNote = renderToStaticMarkup(
    React.createElement(SbomPolicyStatusNote, { data: { policy_active: false, status: "off", policy_version: 0, unread: 2 } }),
  );
  assert.match(offNote, /No licence rules are set/);
  assert.match(offNote, /2 entries/);

  const countsHtml = renderToStaticMarkup(React.createElement(SbomLicenseCounts, { data: sbomPage() }));
  assert.match(countsHtml, /Total/);
  assert.match(countsHtml, /Unknown/);

  const tableHtml = renderToStaticMarkup(
    React.createElement(SbomLicensesTableView, { components: sbomPage().components, filtered: false }),
  );
  assert.ok(tableHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(tableHtml.includes("MIT WITH &lt;img src=x&gt;"));
  assert.ok(!tableHtml.includes("<script>"));
  assert.match(tableHtml, /Forbidden/);
  assert.match(tableHtml, /Unknown/);
  assert.match(tableHtml, /not assessed/);
});
