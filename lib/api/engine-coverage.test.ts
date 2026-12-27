import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ENGINE_COVERAGE_STALE_MS,
  coverageCountsSummary,
  engineCoveragePath,
  engineCoverageReasonLabel,
  engineCoverageStateDisplay,
  engineSourceLabel,
  isCoverageOutOfDate,
  planEngineCoverageRequest,
  sortedCoverageReasons,
  validateEngineCoverage,
  type EngineSourceCoverage,
} from "./engine-coverage";

const CONN = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-27T05:00:00Z");

const source = (over: Partial<EngineSourceCoverage> = {}): EngineSourceCoverage => ({
  source: "native_engine",
  scope: "connection",
  state: "assessed",
  last_good_run: "2026-12-26T05:00:00Z",
  controls_assessed: 12,
  resources_assessed: 40,
  not_assessed: 0,
  not_assessed_reasons: {},
  ...over,
});

test("validateEngineCoverage accepts complete payloads and rejects malformed ones", () => {
  const valid = {
    connections: [
      {
        connection_id: CONN,
        label: "Example AWS",
        provider: "aws",
        ref: "••••9012",
        enabled: true,
        sources: [source()],
      },
    ],
    organisation_sources: [
      source({
        source: "code_scan",
        scope: "organisation",
        controls_assessed: null,
        resources_assessed: 8,
        note: "Recorded per organisation.",
      }),
    ],
  };
  assert.equal(validateEngineCoverage(valid), null);
  assert.notEqual(validateEngineCoverage(null), null);
  assert.notEqual(validateEngineCoverage({ connections: [] }), null);
  assert.notEqual(validateEngineCoverage({ ...valid, connections: [{ ...valid.connections[0], enabled: "yes" }] }), null);
  assert.notEqual(validateEngineCoverage({ ...valid, organisation_sources: [source({ scope: "global" as "organisation" })] }), null);
  assert.notEqual(validateEngineCoverage({ ...valid, organisation_sources: [source({ not_assessed_reasons: { bad: -1 } })] }), null);
  assert.notEqual(validateEngineCoverage({ ...valid, organisation_sources: [source({ last_good_run: 123 as unknown as string })] }), null);
});

test("planEngineCoverageRequest allows empty or UUID connection_id and drops extra parameters", () => {
  assert.deepEqual(planEngineCoverageRequest(""), { ok: true, path: "/api/cloud/engine-coverage" });
  assert.deepEqual(planEngineCoverageRequest(`?connection_id=${CONN.toUpperCase()}&tenant_id=other`), {
    ok: true,
    path: `/api/cloud/engine-coverage?connection_id=${CONN}`,
  });
  const bad = planEngineCoverageRequest("?connection_id=not-a-uuid");
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.status, 400);
  assert.equal(engineCoveragePath(CONN), `/api/cloud/engine-coverage?connection_id=${CONN}`);
  assert.equal(engineCoveragePath(null), "/api/cloud/engine-coverage");
});

test("only fresh assessed sources are green; not run, not set up, out of date and unknown never are", () => {
  const working = engineCoverageStateDisplay(source(), NOW);
  assert.deepEqual(working, { label: "Working", intent: "success", outOfDate: false });

  const oldRun = new Date(NOW - ENGINE_COVERAGE_STALE_MS - 60_000).toISOString();
  const stale = engineCoverageStateDisplay(source({ last_good_run: oldRun }), NOW);
  assert.equal(stale.label, "Out of date");
  assert.notEqual(stale.intent, "success");
  assert.equal(stale.outOfDate, true);

  const failedAfterGood = source({
    last_good_run: "2026-12-26T05:00:00Z",
    latest_attempt_at: "2026-12-27T04:00:00Z",
    latest_attempt_state: "failed",
  });
  assert.equal(isCoverageOutOfDate(failedAfterGood, NOW), true);
  assert.notEqual(engineCoverageStateDisplay(failedAfterGood, NOW).intent, "success");

  for (const st of ["partial", "not_assessed", "not_subscribed", "not_run", "not_applicable", "mystery"]) {
    const shown = engineCoverageStateDisplay(source({ state: st }), NOW);
    assert.notEqual(shown.intent, "success", st);
  }
  assert.equal(engineCoverageStateDisplay(source({ state: "not_run" }), NOW).label, "Not run");
  assert.equal(engineCoverageStateDisplay(source({ state: "not_subscribed" }), NOW).label, "Not set up");
  assert.equal(engineCoverageStateDisplay(source({ state: "not_assessed" }), NOW).label, "Could not check");
  assert.equal(engineCoverageStateDisplay(source({ state: "partial" }), NOW).label, "Partly checked");
  assert.equal(engineCoverageStateDisplay(source({ state: "not_applicable" }), NOW).label, "Does not apply");
});

test("labels, reason sorting and count summaries are plain words and never hide unknown text", () => {
  assert.equal(engineSourceLabel("native_engine"), "Built-in AWS engine");
  assert.equal(engineSourceLabel("imported_guardduty"), "Amazon GuardDuty");
  assert.equal(engineSourceLabel("custom_source"), "custom source");
  assert.equal(engineCoverageReasonLabel("no_completed_run"), "No run has completed yet");
  assert.equal(engineCoverageReasonLabel("AccessDenied"), "AccessDenied");
  assert.deepEqual(sortedCoverageReasons({ b: 2, a: 2, c: 5 }).map((x) => x.key), ["c", "a", "b"]);
  assert.equal(
    coverageCountsSummary(source({ controls_assessed: 1, resources_assessed: null, regions_assessed: 3, not_assessed: 2 })),
    "1 control · 3 regions · 2 not checked",
  );
});
