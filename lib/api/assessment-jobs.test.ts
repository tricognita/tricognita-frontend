import test from "node:test";
import assert from "node:assert/strict";
import { describeAssessment, runAssessment } from "./cloud-onboarding";

const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });

/** Answers each fetch with the next [status, body] in turn and records the URLs asked for. */
function script(steps: Array<[number, unknown]>) {
  const urls: string[] = [];
  let i = 0;
  globalThis.fetch = (async (url: string | URL) => {
    urls.push(String(url));
    const [status, body] = steps[Math.min(i++, steps.length - 1)];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return urls;
}
const fast = { sleep: async () => {} };
const summary = { run_id: "r1", state: "VERIFIED", controls_evaluated: 34, resources_discovered: 11, passed: 20, failed: 8, drifted: 0, not_assessed: 6 };

test("AUD-22: a run that outlives one request is polled to its real result, not reported failed", async () => {
  const urls = script([
    [202, { job_id: "a".repeat(32), state: "RUNNING" }],
    [200, { job_id: "a".repeat(32), state: "RUNNING" }],
    [200, { job_id: "a".repeat(32), state: "RUNNING" }],
    [200, { job_id: "a".repeat(32), state: "DONE", summary }],
  ]);
  const r = await runAssessment("acct-0000000000000001", fast);
  assert.equal(r.state, "VERIFIED");
  assert.equal(r.controlsEvaluated, 34);
  assert.equal(describeAssessment(r).tone, "ok");
  assert.ok(urls[1].endsWith(`/api/assessments/jobs/${"a".repeat(32)}`));
});

test("a transient 502 while polling keeps waiting instead of failing the run", async () => {
  script([
    [202, { job_id: "b".repeat(32), state: "RUNNING" }],
    [502, { error: "backend_unreachable" }],
    [200, { job_id: "b".repeat(32), state: "DONE", summary }],
  ]);
  assert.equal((await runAssessment("acct-0000000000000001", fast)).state, "VERIFIED");
});

test("a job error is a failure with the API's text, never a pass", async () => {
  script([
    [202, { job_id: "c".repeat(32), state: "RUNNING" }],
    [200, { job_id: "c".repeat(32), state: "ERROR", error: "cloud account not found", error_status: 404 }],
  ]);
  const r = await runAssessment("acct-0000000000000001", fast);
  assert.equal(r.state, "FAILED");
  assert.equal(describeAssessment(r).tone, "failed");
  assert.match(describeAssessment(r).text, /cloud account not found/);
});

test("a lost job (404) is 'not finished', pointing to the run history, not failed or passed", async () => {
  script([
    [202, { job_id: "d".repeat(32), state: "RUNNING" }],
    [404, { error: "assessment job not found" }],
  ]);
  const d = describeAssessment(await runAssessment("acct-0000000000000001", fast));
  assert.equal(d.tone, "pending");
  assert.match(d.text, /Verification runs/);
});

test("polling stops at the limit and says the run is still going", async () => {
  script([[202, { job_id: "e".repeat(32), state: "RUNNING" }], [200, { job_id: "e".repeat(32), state: "RUNNING" }]]);
  let t = 0;
  const r = await runAssessment("acct-0000000000000001", { sleep: async () => {}, now: () => (t += 60_000) });
  assert.equal(r.state, "RUNNING");
  assert.equal(describeAssessment(r).tone, "pending");
});

test("an API without async support still returns its synchronous summary", async () => {
  script([[200, summary]]);
  assert.equal((await runAssessment("acct-0000000000000001", fast)).runId, "r1");
});

test("VERIFIED with a discoveryWarning surfaces the warning text honestly", () => {
  const d = describeAssessment({
    runId: "r2",
    state: "VERIFIED",
    accountLabel: "demo-aws",
    provider: "aws",
    controlsEvaluated: 34,
    resourcesDiscovered: 11,
    passed: 20,
    failed: 8,
    drifted: 0,
    notAssessed: 6,
    discoveryWarning: "iam:ListRoles denied in one region",
  });
  assert.equal(d.tone, "ok");
  assert.match(d.text, /6 not assessed/);
  assert.match(d.text, /Note: iam:ListRoles denied in one region/);
});

test("a DONE job missing its summary fails honestly instead of reporting VERIFIED", async () => {
  script([
    [202, { job_id: "f".repeat(32), state: "RUNNING" }],
    [200, { job_id: "f".repeat(32), state: "DONE" }],
  ]);
  const r = await runAssessment("acct-0000000000000001", fast);
  assert.equal(r.state, "FAILED");
  assert.equal(describeAssessment(r).tone, "failed");
});

test("a non-transient 403 while polling throws instead of retrying indefinitely", async () => {
  script([
    [202, { job_id: "1".repeat(32), state: "RUNNING" }],
    [403, { error: "forbidden" }],
  ]);
  await assert.rejects(() => runAssessment("acct-0000000000000001", fast));
});
