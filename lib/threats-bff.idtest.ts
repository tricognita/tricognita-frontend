/** BFF routes for threat detections and retention settings: session, role checks, body shaping and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getDetection, getThreatSettings, listDetections, updateDetectionStatus, updateThreatSettings } from "@/app/api/threats/handlers";
import { apiRequiredRoles, requiresFreshLiveness, roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "11111111-1111-4111-8111-111111111111";
const CONN = "22222222-2222-4222-8222-222222222222";
const DET = {
  id: ID,
  connection_id: CONN,
  source: "cloudtrail",
  rule_id: "ct_root_login",
  rule_version: 1,
  severity: "high",
  title: "Root sign-in",
  principal: "root",
  resources: [],
  region: "us-east-1",
  first_seen_at: "2026-12-20T09:00:00Z",
  last_seen_at: "2026-12-20T10:00:00Z",
  event_count: 1,
  status: "open",
  status_updated_at: null,
};
const PAGE = { detections: [DET], next_cursor: null, counts: { open: 1, closed: 0 }, assessment_state: "assessed", source_states: [] };
const DETAIL = {
  detection: DET,
  events: [],
  events_truncated: false,
  linked_principal: null,
  linked_resources: [],
  links_truncated: false,
  assessment_state: "not_assessed",
  source_states: [],
};
const SETTINGS = { retention_days: 90, min_days: 7, max_days: 365, updated_at: null };

type Call = { url: string; init: RequestInit };
function deps(role: string | null, answer: () => Response, calls: Call[] = [], mfa = false): UpstreamDeps {
  const session: UpstreamSession | null = role ? { email: "user@example.com", tenantId: "t1", role, mfa } : null;
  return {
    getSession: async () => session,
    secret: () => ({ secret: "s".repeat(40) }),
    mintToken: async () => "jit",
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer();
    }) as unknown as typeof fetch,
    goApi: "http://api.test",
  };
}
const ok = (body: unknown, status = 200) => () => Response.json(body, { status });
const req = (method: string, url: string, body?: unknown) =>
  new Request(url, {
    method,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });

test("reading needs a session; status changes need assigner roles; retention changes need ADMIN", async () => {
  const calls: Call[] = [];
  const listUrl = "http://x/api/threats/detections";
  assert.equal((await listDetections(req("GET", listUrl), deps(null, ok(PAGE), calls))).status, 401);
  assert.equal((await getDetection(ID, deps(null, ok(DETAIL), calls))).status, 401);
  assert.equal((await getThreatSettings(deps(null, ok(SETTINGS), calls))).status, 401);
  assert.equal((await updateDetectionStatus(req("PATCH", `${listUrl}/${ID}`, { status: "closed", reason: "ok" }), ID, deps(null, ok(DET), calls))).status, 401);
  assert.equal((await updateThreatSettings(req("PUT", "http://x/api/threats/settings", { retention_days: 30 }), deps(null, ok(SETTINGS), calls))).status, 401);

  for (const role of ["VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal((await updateDetectionStatus(req("PATCH", `${listUrl}/${ID}`, { status: "closed", reason: "ok" }), ID, deps(role, ok(DET), calls))).status, 403, role);
    assert.equal(roleMayCallApi(role, `/api/threats/detections/${ID}`, "PATCH"), false, role);
  }
  for (const role of ["SECOPS", "SOC_LEAD", "VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal((await updateThreatSettings(req("PUT", "http://x/api/threats/settings", { retention_days: 30 }), deps(role, ok(SETTINGS), calls))).status, 403, role);
    assert.equal(roleMayCallApi(role, "/api/threats/settings", "PUT"), false, role);
  }
  assert.equal(calls.length, 0);

  assert.equal(roleMayCallApi("DESIGNER", "/api/threats/detections"), false);
  assert.equal(roleMayCallApi("DESIGNER", "/api/threats/settings"), false);
  assert.deepEqual(apiRequiredRoles(`/api/threats/detections/${ID}`, "PATCH"), ["ADMIN", "SECOPS", "SOC_LEAD"]);
  assert.deepEqual(apiRequiredRoles("/api/threats/settings", "PUT"), ["ADMIN"]);
  assert.equal(requiresFreshLiveness(`/api/threats/detections/${ID}`, "PATCH"), true);
  assert.equal(requiresFreshLiveness("/api/threats/settings", "PUT"), true);

  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "AUDITOR", "VIEWER"]) {
    assert.equal((await listDetections(req("GET", listUrl), deps(role, ok(PAGE)))).status, 200, role);
    assert.equal((await getThreatSettings(deps(role, ok(SETTINGS)))).status, 200, role);
  }
});

test("only known fields and query parameters travel upstream", async () => {
  const calls: Call[] = [];
  const d = deps("SECOPS", ok(PAGE), calls);
  assert.equal((await listDetections(req("GET", "http://x/api/threats/detections?status=open&severity=HIGH&source=cloudtrail&q=root&tenant_id=other"), d)).status, 200);
  assert.equal(calls[0].url, "http://api.test/api/threats/detections?status=open&severity=high&source=cloudtrail&q=root");

  assert.equal((await updateDetectionStatus(req("PATCH", `http://x/api/threats/detections/${ID}`, { status: "CLOSED", reason: " Tested ", extra: "drop" }), ID, deps("SOC_LEAD", ok(DET), calls))).status, 200);
  assert.equal(calls[1].url, `http://api.test/api/threats/detections/${ID}`);
  assert.equal(calls[1].init.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[1].init.body as string), { status: "closed", reason: "Tested" });

  assert.equal((await updateThreatSettings(req("PUT", "http://x/api/threats/settings", { retention_days: 30, tenant_id: "other" }), deps("ADMIN", ok({ ...SETTINGS, retention_days: 30 }), calls, true))).status, 200);
  assert.equal(calls[2].url, "http://api.test/api/threats/settings");
  assert.equal(calls[2].init.method, "PUT");
  assert.deepEqual(JSON.parse(calls[2].init.body as string), { retention_days: 30 });
});

test("bad input is refused here; API refusals pass through; incomplete answers fail with 502", async () => {
  const calls: Call[] = [];
  const d = deps("ADMIN", ok(DET), calls, true);
  assert.equal((await listDetections(req("GET", "http://x/api/threats/detections?status=unknown"), d)).status, 400);
  assert.equal((await getDetection("bad-id", d)).status, 404);
  for (const body of ["nope", {}, { status: "closed", reason: "   " }, { status: "other", reason: "ok" }]) {
    assert.equal((await updateDetectionStatus(req("PATCH", `http://x/api/threats/detections/${ID}`, body), ID, d)).status, 400);
  }
  assert.equal((await updateDetectionStatus(req("PATCH", "http://x/api/threats/detections/bad", { status: "closed", reason: "ok" }), "bad", d)).status, 404);
  assert.equal((await updateDetectionStatus(req("PATCH", `http://x/api/threats/detections/${ID}`, { status: "closed", reason: "x".repeat(5000) }), ID, d)).status, 413);
  for (const body of ["nope", {}, { retention_days: 6 }, { retention_days: 366 }]) {
    assert.equal((await updateThreatSettings(req("PUT", "http://x/api/threats/settings", body), d)).status, 400);
  }
  assert.equal((await updateThreatSettings(req("PUT", "http://x/api/threats/settings", { retention_days: 30, pad: "x".repeat(3000) }), d)).status, 413);
  assert.equal(calls.length, 0);

  const mfaRes = await updateThreatSettings(req("PUT", "http://x/api/threats/settings", { retention_days: 30 }), deps("ADMIN", ok({ error: "mfa_required" }, 403)));
  assert.equal(mfaRes.status, 403);
  assert.equal(((await mfaRes.json()) as { error: string }).error, "mfa_required");

  assert.equal((await listDetections(req("GET", "http://x/api/threats/detections"), deps("ADMIN", ok({})))).status, 502);
  assert.equal((await getDetection(ID, deps("ADMIN", ok({})))).status, 502);
  assert.equal((await updateDetectionStatus(req("PATCH", `http://x/api/threats/detections/${ID}`, { status: "closed", reason: "ok" }), ID, deps("ADMIN", ok({})))).status, 502);
  assert.equal((await getThreatSettings(deps("ADMIN", ok({})))).status, 502);
  assert.equal((await updateThreatSettings(req("PUT", "http://x/api/threats/settings", { retention_days: 30 }), deps("ADMIN", ok({})))).status, 502);
});
