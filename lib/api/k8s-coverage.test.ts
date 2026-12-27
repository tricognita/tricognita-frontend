import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatRuleSeverity,
  formatScope,
  isPartialRuleNote,
  parseK8sCoverage,
  sectionCoverageState,
  validateK8sCoverage,
  type BenchmarkCoverage,
} from "./k8s-coverage";

const SAMPLE: BenchmarkCoverage = {
  documents: [
    {
      name: "CIS Kubernetes Benchmark",
      version: "v1.10.0",
      covered: [
        { section: "5.2.2", summary: "privileged container restriction", rule_ids: ["K8S-001"] },
        { section: "5.1.2", summary: "secret read access restriction", rule_ids: ["K8S-021"] },
      ],
      not_covered: [
        { section: "1.2", summary: "API server flags", status: "not covered" },
      ],
    },
    {
      name: "NSA/CISA Kubernetes Hardening Guide",
      version: "v1.2",
      covered: [
        { section: "Upgrading and Application Security Practices", summary: "immutable pinned container image tags", rule_ids: ["K8S-012"] },
      ],
      not_covered: [
        { section: "Upgrading and Application Security Practices (partial)", summary: "upgrades and signing", status: "not covered" },
      ],
    },
  ],
  rules: [
    {
      rule_id: "K8S-001",
      title: "Container running as privileged",
      severity: "CRITICAL",
      scope: "workload",
      cis_kubernetes: ["5.2.2"],
      note: "Checks privileged container flag in Pod, controller, and CronJob specs.",
    },
    {
      rule_id: "K8S-012",
      title: "Container image uses latest tag",
      severity: "MEDIUM",
      scope: "workload",
      nsa_cisa: ["Upgrading and Application Security Practices"],
    },
    {
      rule_id: "K8S-021",
      title: "Cluster-wide get or list access to secrets",
      severity: "CRITICAL",
      scope: "rbac",
      cis_kubernetes: ["5.1.2"],
      note: "Partial: flags cluster-wide get/list only; does not report namespaced secret reads or watch-only rules.",
    },
  ],
};

test("validateK8sCoverage accepts a valid payload and an empty payload", () => {
  assert.equal(validateK8sCoverage(SAMPLE), null);
  assert.equal(validateK8sCoverage({ documents: [], rules: [] }), null);
});

test("validateK8sCoverage rejects malformed or incomplete answers", () => {
  const bad = [
    null,
    [],
    {},
    { documents: [] },
    { rules: [] },
    { documents: [{ name: "", version: "v1", covered: [], not_covered: [] }], rules: [] },
    { documents: [{ name: "CIS", version: "v1", covered: "bad", not_covered: [] }], rules: [] },
    { documents: [{ name: "CIS", version: "v1", covered: [{ section: "1", summary: "s", rule_ids: [1] }], not_covered: [] }], rules: [] },
    { documents: [{ name: "CIS", version: "v1", covered: [], not_covered: [{ section: "1", summary: "s" }] }], rules: [] },
    { documents: [], rules: [{ rule_id: "K8S-001", title: "t", severity: "HIGH", scope: "workload", cis_kubernetes: "5.2.2" }] },
    { documents: [], rules: [{ rule_id: "K8S-001", title: "t", severity: "HIGH", scope: "workload", note: 42 }] },
  ];
  for (const item of bad) {
    assert.notEqual(validateK8sCoverage(item), null, JSON.stringify(item));
    assert.throws(() => parseK8sCoverage(item));
  }
});

test("partial rules and sections are flagged without inventing wire fields", () => {
  const parsed = parseK8sCoverage(SAMPLE);
  const byId = new Map(parsed.rules.map((r) => [r.rule_id, r]));
  assert.equal(isPartialRuleNote(byId.get("K8S-001")?.note), false);
  assert.equal(isPartialRuleNote(byId.get("K8S-021")?.note), true);
  assert.equal(isPartialRuleNote("Checks pod-level seccompProfile presence only; does not validate its type."), true);

  assert.deepEqual(sectionCoverageState(parsed.documents[0].covered[0], parsed.documents[0], byId), {
    status: "checked",
    notes: [],
  });
  const secPartial = sectionCoverageState(parsed.documents[0].covered[1], parsed.documents[0], byId);
  assert.equal(secPartial.status, "partial");
  assert.equal(secPartial.notes.length, 1);

  const nsaPartial = sectionCoverageState(parsed.documents[1].covered[0], parsed.documents[1], byId);
  assert.equal(nsaPartial.status, "partial");
});

test("unknown scope and severity stay unknown", () => {
  assert.equal(formatScope("workload"), "Workloads");
  assert.equal(formatScope("rbac"), "Access rights (RBAC)");
  assert.equal(formatScope("other"), "Unknown");
  assert.equal(formatRuleSeverity("CRITICAL"), "critical");
  assert.equal(formatRuleSeverity("weird"), "unknown");
});
