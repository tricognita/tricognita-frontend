/** BFF route for GET /api/k8s/clusters: session, role refusal, upstream passthrough, and completeness check. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getK8sClusters } from "@/app/api/k8s/clusters/handlers";
import { roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const CLUSTERS = {
  clusters: [
    {
      cluster: "prod-example",
      source: "cluster:prod-example",
      last_run: {
        id: "11111111-1111-4111-8111-111111111111",
        checked_at: "2026-12-26T12:00:00Z",
        complete: true,
        objects_checked: 12,
        not_checked: 0,
        not_checked_items: [],
        findings_count: 1,
        stale_removed: 0,
        result: "complete",
      },
      findings: { CRITICAL: 0, HIGH: 1, MEDIUM: 0, LOW: 0, total: 1 },
      out_of_date: false,
      status: "complete",
    },
  ],
  count: 1,
  stale_after_hours: 48,
};

type Call = { url: string; init: RequestInit };
function deps(role: string | null, answer: () => Response, calls: Call[] = []): UpstreamDeps {
  const session: UpstreamSession | null = role ? { email: "a@example.com", tenantId: "t1", role } : null;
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

const READ_ROLES = [
  "ADMIN",
  "SECOPS",
  "AUDITOR",
  "SOC_LEAD",
  "DEVSECOPS",
  "CLOUD_ENGINEER",
  "RED_TEAMER",
  "FINOPS_ANALYST",
  "CLIENT",
  "VIEWER",
];

test("requires a session and admits the same roles as /api/cloud/kspm", async () => {
  const calls: Call[] = [];
  assert.equal((await getK8sClusters(deps(null, ok(CLUSTERS), calls))).status, 401);
  assert.equal((await getK8sClusters(deps("DESIGNER", ok(CLUSTERS), calls))).status, 403);
  assert.equal((await getK8sClusters(deps("UNKNOWN", ok(CLUSTERS), calls))).status, 403);
  assert.equal(calls.length, 0);
  assert.equal(roleMayCallApi("DESIGNER", "/api/k8s/clusters", "GET"), false);
  for (const role of READ_ROLES) {
    const res = await getK8sClusters(deps(role, ok(CLUSTERS), calls));
    assert.equal(res.status, 200, role);
  }
  assert.equal(calls.length, READ_ROLES.length);
  assert.equal(calls[0].url, "http://api.test/api/k8s/clusters");
  assert.equal(calls[0].init.method, "GET");
});

test("upstream refusals pass through and incomplete responses return 502", async () => {
  assert.equal((await getK8sClusters(deps("VIEWER", ok({ error: "unauthorized" }, 401)))).status, 401);
  assert.equal((await getK8sClusters(deps("VIEWER", ok({ error: "forbidden" }, 403)))).status, 403);
  assert.equal((await getK8sClusters(deps("VIEWER", ok({ error: "boom" }, 500)))).status, 500);
  assert.equal((await getK8sClusters(deps("VIEWER", ok({})))).status, 502);
  assert.equal((await getK8sClusters(deps("VIEWER", ok({ clusters: "bad" })))).status, 502);
});
