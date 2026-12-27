/** BFF contract for GET /api/cloud/engine-coverage: session, role check, query shaping, validation and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";
import { callUpstream, type UpstreamDeps, type UpstreamSession } from "./bff-upstream";
import { planEngineCoverageRequest, validateEngineCoverage } from "./api/engine-coverage";

const CONN = "11111111-1111-4111-8111-111111111111";
const BODY = {
  connections: [
    {
      connection_id: CONN,
      label: "Example AWS",
      provider: "aws",
      ref: "••••9012",
      enabled: true,
      sources: [
        {
          source: "native_engine",
          scope: "connection",
          state: "not_run",
          last_good_run: null,
          controls_assessed: null,
          resources_assessed: null,
          not_assessed: 0,
          not_assessed_reasons: {},
        },
      ],
    },
  ],
  organisation_sources: [],
};

type Call = { url: string; init: RequestInit };
function deps(role: string | null, answer: () => Response, calls: Call[] = []): UpstreamDeps {
  const session: UpstreamSession | null = role ? { email: "user@example.com", tenantId: "t1", role } : null;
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

const call = (search: string, d: UpstreamDeps) => {
  const plan = planEngineCoverageRequest(search);
  return callUpstream(
    {
      path: plan.ok ? plan.path : "/api/cloud/engine-coverage",
      precheck: () => (plan.ok ? null : Response.json({ error: "invalid_request", message: plan.message }, { status: plan.status })),
      validate: validateEngineCoverage,
    },
    d,
  );
};

test("edge authorization matches /api/cloud/cnapp/summary for every role", () => {
  const roles = [
    "ADMIN", "SECOPS", "AUDITOR", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER",
    "RED_TEAMER", "FINOPS_ANALYST", "CLIENT", "VIEWER", "DESIGNER", null, undefined,
  ];
  const path = "/api/cloud/engine-coverage";
  const sibling = "/api/cloud/cnapp/summary";
  assert.deepEqual(apiRequiredRoles(path, "GET"), apiRequiredRoles(sibling, "GET"));
  for (const role of roles) {
    assert.equal(roleMayCallApi(role, path, "GET"), roleMayCallApi(role, sibling, "GET"), String(role));
  }
  assert.equal(roleMayCallApi("VIEWER", path, "GET"), true);
  assert.equal(roleMayCallApi("AUDITOR", path, "GET"), true);
  assert.equal(roleMayCallApi("DESIGNER", path, "GET"), false);
  assert.equal(roleMayCallApi(null, path, "GET"), false);
});

test("requires a session, rejects bad connection_id before upstream, and forwards valid responses", async () => {
  const calls: Call[] = [];
  assert.equal((await call("", deps(null, () => Response.json(BODY), calls))).status, 401);
  assert.equal((await call("?connection_id=bad-id", deps("VIEWER", () => Response.json(BODY), calls))).status, 400);
  assert.equal(calls.length, 0);

  const ok = await call(`?connection_id=${CONN}&tenant_id=other`, deps("VIEWER", () => Response.json(BODY), calls));
  assert.equal(ok.status, 200);
  assert.equal(calls[0].url, `http://api.test/api/cloud/engine-coverage?connection_id=${CONN}`);
  assert.deepEqual(await ok.json(), BODY);
});

test("passes upstream 4xx refusals through and turns malformed 200 bodies into 502", async () => {
  const r403 = await call("", deps("VIEWER", () => Response.json({ error: "forbidden", detail: "internal" }, { status: 403 })));
  assert.equal(r403.status, 403);
  assert.deepEqual(await r403.json(), { error: "forbidden" });

  const r502 = await call("", deps("VIEWER", () => Response.json({ connections: [] })));
  assert.equal(r502.status, 502);
});
