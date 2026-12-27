/** BFF contract for GET /api/cloud/inventory/changes/{id}/who: session, rights, path check, validation and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";
import { callUpstream, type UpstreamDeps, type UpstreamSession } from "./bff-upstream";
import { isChangeWhoPath, validateChangeWho } from "./api/change-attribution";

const ID = "11111111-1111-4111-8111-111111111111";
const ACC = "22222222-2222-4222-8222-222222222222";
const FROM = "33333333-3333-4333-8333-333333333333";
const TO = "44444444-4444-4444-8444-444444444444";

const snap = (scanId: string, observedAt: string) => ({
  scan_id: scanId,
  observed_at: observedAt,
  engine: "native-aws",
  full_scope: true,
  had_gaps: false,
  resources: 3,
});

const WHO = {
  change_id: ID,
  resource_id: "example-bucket",
  resource_name: "example-bucket",
  region: "us-east-1",
  from: snap(FROM, "2026-12-26T09:00:00Z"),
  to: snap(TO, "2026-12-26T11:00:00Z"),
  state: "none_found",
  period_complete: true,
  truncated: false,
  events: [],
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

const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
const call = (path: string, search: string, d: UpstreamDeps) =>
  callUpstream(
    {
      path: `/api/cloud/${path}${search}`,
      precheck: () => (isChangeWhoPath(path) ? null : notFound()),
      validate: validateChangeWho,
    },
    d,
  );

test("edge authorization matches /api/cloud/inventory/changes for every role", () => {
  const roles = [
    "ADMIN", "SECOPS", "AUDITOR", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER",
    "RED_TEAMER", "FINOPS_ANALYST", "CLIENT", "VIEWER", "DESIGNER", null, undefined,
  ];
  const whoPath = `/api/cloud/inventory/changes/${ID}/who`;
  const changesPath = "/api/cloud/inventory/changes";
  assert.deepEqual(apiRequiredRoles(whoPath, "GET"), apiRequiredRoles(changesPath, "GET"));
  for (const role of roles) {
    assert.equal(roleMayCallApi(role, whoPath, "GET"), roleMayCallApi(role, changesPath, "GET"), String(role));
  }
  assert.equal(roleMayCallApi("VIEWER", whoPath, "GET"), true);
  assert.equal(roleMayCallApi("AUDITOR", whoPath, "GET"), true);
  assert.equal(roleMayCallApi("DESIGNER", whoPath, "GET"), false);
  assert.equal(roleMayCallApi(null, whoPath, "GET"), false);
});

test("requires a session, rejects bad paths before upstream, and forwards valid responses", async () => {
  const calls: Call[] = [];
  const qs = `?account=${ACC}&from=${FROM}&to=${TO}`;
  assert.equal((await call(`inventory/changes/${ID}/who`, qs, deps(null, () => Response.json(WHO), calls))).status, 401);
  assert.equal((await call("inventory/changes/bad-id/who", qs, deps("VIEWER", () => Response.json(WHO), calls))).status, 404);
  assert.equal((await call(`inventory/changes/${ID}/who/extra`, qs, deps("VIEWER", () => Response.json(WHO), calls))).status, 404);
  assert.equal(calls.length, 0);

  const okRes = await call(`inventory/changes/${ID}/who`, qs, deps("VIEWER", () => Response.json(WHO), calls));
  assert.equal(okRes.status, 200);
  assert.equal(calls[0].url, `http://api.test/api/cloud/inventory/changes/${ID}/who${qs}`);
  assert.deepEqual(await okRes.json(), WHO);
});

test("passes upstream 4xx refusals through and turns malformed 200 bodies into 502", async () => {
  const qs = `?account=${ACC}&from=${FROM}&to=${TO}`;
  const r400 = await call(
    `inventory/changes/${ID}/who`,
    qs,
    deps("VIEWER", () => Response.json({ error: "from must be an earlier scan than to", detail: "internal" }, { status: 400 })),
  );
  assert.equal(r400.status, 400);
  assert.deepEqual(await r400.json(), { error: "from must be an earlier scan than to" });

  const r404 = await call(
    `inventory/changes/${ID}/who`,
    qs,
    deps("VIEWER", () => Response.json({ error: "change not found" }, { status: 404 })),
  );
  assert.equal(r404.status, 404);

  const r502 = await call(`inventory/changes/${ID}/who`, qs, deps("VIEWER", () => Response.json({ state: "none_found" })));
  assert.equal(r502.status, 502);
});
