import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkWorkloadFile,
  emptyText,
  parseDataStores,
  parseFileCheck,
  parseKubernetes,
  parseThreats,
  rbacRoleSourceText,
  rbacScopeText,
  wireTime,
} from "./cloud-views";

const cov = { excepted: 0, truncated: false, assessed: true, accounts_assessed: 1, accounts_total: 1, as_of: "2026-01-02T00:00:00Z" };
const store = { source: "dspm_classifier", resource_type: "s3_bucket", resource_ref: "records", sensitivity: "HIGH", classification: "PII", regulations: [], exposure: "no_open_finding" };
const k8s = { source: "eks_scan", rule_id: "eks_x", title: "Endpoint is public", severity: "HIGH", resource_ref: "cluster/a", remediation: "{\"text\":\"Close it\"}" };
const threat = { source: "guardduty", rule_id: "r", title: "Finding", severity: "HIGH", tactic: "suspicious_activity", resource_ref: "i-1", observed_at: "2026-01-02 03:04:05+00" };
const stores = (assets: object[], over = {}) => parseDataStores({ ...cov, assets, count: assets.length, restricted_count: 0, ...over });
const kube = (findings: object[], over = {}) => parseKubernetes({ ...cov, eks_clusters: 1, findings, count: findings.length, ...over });
const threats = (rows: object[], over = {}) => parseThreats({ ...cov, threats: rows, count: rows.length, ...over });

test("a store that was not classified has no sensitivity, whatever else is known", () => {
  assert.equal(stores([store]).stores[0].sensitivity, "high");
  for (const o of [{ sensitivity: "UNCLASSIFIED" }, { classification: "NOT_CLASSIFIED" }]) {
    const s = stores([{ ...store, ...o }]).stores[0];
    assert.equal(s.sensitivity, null);
    assert.equal(s.kind, null);
  }
  assert.equal(stores([{ ...store, resource_ref: "arn:aws:s3:::records" }]).stores[0].name, "records");
});

test("Kubernetes findings say where they come from, with the fix as text and optional rbac", () => {
  const rbac = {
    role: "ClusterRole/cluster-admin",
    role_source: "builtin",
    bound: true,
    scope: "cluster",
    rules: ["built-in cluster-admin: apiGroups=[*] resources=[*] verbs=[*]"],
    bindings: ["ClusterRoleBinding/ops-admin"],
    subjects: ["User:alice@example.com"],
  };
  const r = kube([
    k8s,
    { ...k8s, source: "k8s_manifest", namespace: "n", remediation: "Set it", rbac },
  ]);
  assert.deepEqual(r.findings.map((f) => [f.source, f.fix]), [["eks", "Close it"], ["file", "Set it"]]);
  assert.equal(r.findings[0].rbac, null);
  assert.deepEqual(r.findings[1].rbac?.subjects, ["User:alice@example.com"]);
  assert.deepEqual(r.findings[1].rbac?.bindings, ["ClusterRoleBinding/ops-admin"]);
  assert.equal(r.findings[1].rbac?.role, "ClusterRole/cluster-admin");
  assert.throws(() => kube([{ ...k8s, source: "new" }]));
  assert.throws(() => kube([{ ...k8s, rbac: { role: 123 } }]));
});

test("a missing safeguard is not a threat, and a sent event is named by its event", () => {
  const r = threats([threat, { ...threat, tactic: "missing_safeguard" }, { ...threat, source: "cdr_event", rule_id: "StopLogging", title: "Turn it on again", severity: "" }]);
  assert.deepEqual(r.threats.map((t) => [t.title, t.severity, t.advice]), [["Finding", "high", ""], ["StopLogging", "unknown", "Turn it on again"]]);
  assert.equal(r.safeguards.length, 1);
  assert.equal(r.threats[0].observedAt, "2026-01-02T03:04:05+00:00");
  assert.equal(wireTime("not a time"), null);
});

test("an unreadable or contradictory answer is an error, never an empty list", () => {
  const bodies = [null, [], {}, { ...cov }];
  for (const parse of [parseDataStores, parseKubernetes, parseThreats]) for (const b of bodies) assert.throws(() => parse(b));
  for (const over of [{ count: 3 }, { count: undefined }, { accounts_total: undefined }, { accounts_assessed: 2 }, { as_of: undefined }, { excepted: -1 }]) {
    assert.throws(() => stores([store], over));
    assert.throws(() => kube([k8s], over));
    assert.throws(() => threats([threat], over));
  }
  assert.throws(() => stores([store], { restricted_count: null }));
  assert.throws(() => stores([{ ...store, sensitivity: "" }]));
});

test("an empty list is an all-clear only when every account was checked", () => {
  const e = (o: object) => emptyText({ accountsAssessed: 1, accountsTotal: 1, asOf: null, excepted: 0, truncated: false, ...o }, "problems", "this");
  assert.match(e({ accountsTotal: 0, accountsAssessed: 0 }).title, /No connected AWS accounts/);
  assert.match(e({ accountsAssessed: 0 }).description, /not an all-clear/);
  assert.match(e({ accountsTotal: 2 }).description, /does not mean/);
  assert.match(e({ excepted: 1 }).description, /approved exception/);
  assert.match(e({}).description, /nothing failed/);
});

test("a file check names what it left out, and one that checked nothing is not a result", () => {
  const body = { checked: 2, summary: { total: 3 }, not_checked: [{ kind: "Service", name: "a", reason: "unsupported_kind" }, { reason: "new" }] };
  const r = parseFileCheck(body);
  assert.deepEqual([r.checked, r.problems, r.notChecked[0].reason, r.notChecked[1].reason], [2, 3, "this kind of object is not checked", "no reason was given"]);
  for (const bad of [null, {}, { ...body, checked: 0 }, { ...body, checked: undefined }, { ...body, not_checked: undefined }, { ...body, summary: {} }]) assert.throws(() => parseFileCheck(bad));
});

test("RBAC not_checked reasons are explained in plain words and allow checked=0 when incomplete", () => {
  const body = {
    checked: 0,
    summary: { total: 1 },
    not_checked: [
      { kind: "RoleBinding", name: "missing-ref", reason: "role_not_submitted" },
      { kind: "ClusterRole", name: "agg-view", reason: "aggregated_role_not_fully_known" },
    ],
    findings: [
      {
        rule_id: "K8S-027",
        title: "Binding grants rights to anonymous or unauthenticated subjects",
        severity: "CRITICAL",
        resource_name: "missing-ref",
        resource_kind: "RoleBinding",
        namespace: "example",
        remediation: "Remove system:anonymous.",
        rbac: {
          role: "ClusterRole/custom-role",
          role_source: "role_not_submitted",
          bound: true,
          scope: "namespace:example",
          rules: ["role_not_submitted"],
          bindings: ["RoleBinding/example/missing-ref"],
          subjects: ["User:system:anonymous"],
          aggregation_selectors: ["{\"matchLabels\":{\"app\":\"example\"}}"],
        },
      },
    ],
  };
  const r = parseFileCheck(body);
  assert.equal(r.checked, 0);
  assert.match(r.notChecked[0].reason, /not included in this file/);
  assert.match(r.notChecked[1].reason, /aggregated ClusterRole/);
  assert.equal(r.findings.length, 1);
  assert.deepEqual(r.findings[0].rbac?.subjects, ["User:system:anonymous"]);
  assert.equal(rbacScopeText("namespace:example"), "Namespace: example");
  assert.equal(rbacScopeText("cluster"), "Cluster-wide");
  assert.equal(rbacScopeText("unbound"), "Unbound (in this file)");
  assert.match(rbacRoleSourceText("role_not_submitted"), /rights unknown/);
  assert.match(rbacRoleSourceText("builtin"), /built-in/);
  assert.equal(rbacRoleSourceText("other"), "unknown source");
});

test("unbound RBAC finding keeps full_risk_severity and malformed rbac is rejected", () => {
  const body = {
    checked: 1,
    summary: { total: 1 },
    not_checked: [],
    findings: [
      {
        rule_id: "K8S-017",
        title: "Role uses wildcard verbs or resources (not bound in what was submitted)",
        severity: "LOW",
        resource_name: "wide",
        resource_kind: "Role",
        namespace: "example",
        rbac: {
          role: "Role/example/wide",
          role_source: "submitted",
          bound: false,
          scope: "unbound",
          rules: ["rule[0]: apiGroups=[*] resources=[*] verbs=[*]"],
          full_risk_severity: "CRITICAL",
        },
      },
    ],
  };
  const r = parseFileCheck(body);
  assert.equal(r.findings[0].rbac?.bound, false);
  assert.equal(r.findings[0].rbac?.fullRiskSeverity, "critical");
  assert.throws(() => parseFileCheck({ ...body, findings: [{ rule_id: "K8S-017", rbac: { role: "x" } }] }));
  assert.throws(() => parseFileCheck({ ...body, findings: "not-an-array" }));
});

test("manifest_too_large refusal is shown in plain words", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "manifest_too_large" }), { status: 413, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  try {
    await assert.rejects(
      () => checkWorkloadFile(JSON.stringify({ kind: "List", items: [] })),
      (err: Error) => {
        assert.match(err.message, /too large or has too many objects/i);
        assert.match(err.message, /5,000/);
        assert.doesNotMatch(err.message, /manifest_too_large/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
