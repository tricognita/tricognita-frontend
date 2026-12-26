import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyText, parseDataStores, parseFileCheck, parseKubernetes, parseThreats, wireTime } from "./cloud-views";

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

test("Kubernetes findings say where they come from, with the fix as text", () => {
  const r = kube([k8s, { ...k8s, source: "k8s_manifest", namespace: "n", remediation: "Set it" }]);
  assert.deepEqual(r.findings.map((f) => [f.source, f.fix]), [["eks", "Close it"], ["file", "Set it"]]);
  assert.throws(() => kube([{ ...k8s, source: "new" }]));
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
