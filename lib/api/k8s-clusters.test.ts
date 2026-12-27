import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clusterNotCheckedReasonText,
  clusterNotCheckedText,
  clusterProblemTotal,
  clusterStatusDisplay,
  normalizeSeverityCounts,
  parseK8sClusters,
  validateK8sClusters,
  type K8sClustersResponse,
} from "./k8s-clusters";

const RUN = {
  id: "11111111-1111-4111-8111-111111111111",
  checked_at: "2026-12-26T12:00:00Z",
  complete: true,
  objects_checked: 42,
  not_checked: 1,
  not_checked_items: [{ kind: "Service", name: "api-svc", reason: "unsupported_kind" }],
  findings_count: 6,
  stale_removed: 0,
  result: "complete",
};
const ROW = {
  cluster: "prod-example",
  source: "cluster:prod-example",
  last_run: RUN,
  findings: { CRITICAL: 1, HIGH: 2, MEDIUM: 3, LOW: 0, total: 6 },
  out_of_date: false,
  status: "complete",
};
const SAMPLE: K8sClustersResponse = { clusters: [ROW], count: 1, stale_after_hours: 48 };

test("validateK8sClusters accepts the API's answers, with and without a recorded run", () => {
  assert.equal(validateK8sClusters(SAMPLE), null);
  assert.equal(validateK8sClusters({ clusters: [], count: 0, stale_after_hours: 48 }), null);
  const orphan = { ...ROW, last_run: null, out_of_date: null, status: "not_assessed" };
  assert.equal(validateK8sClusters({ ...SAMPLE, clusters: [orphan] }), null);
  assert.equal(parseK8sClusters(SAMPLE).clusters[0].cluster, "prod-example");
});

test("validateK8sClusters rejects malformed or incomplete payloads", () => {
  const row = (r: object) => ({ ...SAMPLE, clusters: [{ ...ROW, ...r }] });
  const run = (r: object) => row({ last_run: { ...RUN, ...r } });
  for (const item of [
    null, [], {}, { ...SAMPLE, clusters: "nope" }, { ...SAMPLE, truncated: "yes" }, { ...SAMPLE, stale_after_hours: 0 }, { ...SAMPLE, count: undefined },
    row({ cluster: "  " }), row({ status: "" }), row({ last_run: undefined }), row({ out_of_date: undefined }), row({ findings: null }), row({ findings: { HIGH: 1 } }), row({ findings: { HIGH: -2, total: 0 } }),
    run({ checked_at: "not-a-date" }), run({ complete: undefined }), run({ objects_checked: -1 }), run({ not_checked: 1.5 }), run({ not_checked_items: "none" }), run({ not_checked_items: [{ kind: "Pod", name: "p" }] }),
  ]) {
    assert.notEqual(validateK8sClusters(item), null, JSON.stringify(item));
    assert.throws(() => parseK8sClusters(item));
  }
});

test("only a recorded, complete and recent run is green", () => {
  const show = (r: object) => clusterStatusDisplay({ ...ROW, ...r });
  assert.deepEqual(show({}), { label: "Checked", intent: "success" });
  assert.equal(show({ status: "out_of_date", out_of_date: true }).label, "Out of date");
  assert.equal(show({ status: "partial" }).label, "Partly checked");
  assert.equal(show({ status: "not_assessed", last_run: null }).label, "Not checked");
  for (const r of [{ out_of_date: true }, { last_run: null }, { last_run: { ...RUN, complete: false } }, { status: "something_else" }, { status: "partial" }]) {
    assert.notEqual(show(r).intent, "success", JSON.stringify(r).slice(0, 80));
  }
});

test("severity counts normalise case and keep unknown keys visible", () => {
  const counts = normalizeSeverityCounts({ CRITICAL: 1, high: 2, Medium: 3, LOW: 4, SEVERE: 5, total: 15 });
  assert.deepEqual(counts, { critical: 1, high: 2, medium: 3, low: 4, unknown: 5 });
  assert.equal(clusterProblemTotal(counts), 15);
});

test("not-checked items render in plain words without hiding unknown reasons", () => {
  assert.equal(clusterNotCheckedReasonText("unsupported_kind"), "this kind of object is not checked");
  assert.equal(clusterNotCheckedReasonText("partial_export"), "the export did not include every supported object kind");
  assert.equal(clusterNotCheckedReasonText("cluster_out_of_date"), "no run has been reported in the last 48 hours");
  assert.equal(clusterNotCheckedReasonText("custom_reason"), "custom_reason");
  assert.equal(clusterNotCheckedReasonText("  "), "no reason was given");
  assert.equal(
    clusterNotCheckedText({ kind: "RoleBinding", name: "example-bind", reason: "role_not_submitted" }),
    "RoleBinding example-bind: the Role or ClusterRole it references was not included in this file, so its rights are not known",
  );
  assert.equal(clusterNotCheckedText({ reason: "unreadable" }), "An object: it could not be read");
});
