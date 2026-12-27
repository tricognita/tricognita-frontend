/** BFF route for GET /api/code/rule-parity: session, role refusal, upstream passthrough, and completeness check. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getCodeRuleParity } from "@/app/api/code/rule-parity/handlers";
import { roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const PARITY = {
  rules: [
    {
      rule_id: "IAC-001",
      title: "S3 bucket allows public access",
      resource_types: ["aws_s3_bucket"],
      native_check: "s3_bucket_public_access",
      tricognita_control: "EXAMPLE-1",
    },
  ],
  summary: { total: 1, mapped: 1, unmapped: 0, with_control: 1 },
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

test("requires a session and admits the same roles as /api/code/scans GET", async () => {
  const calls: Call[] = [];
  assert.equal((await getCodeRuleParity(deps(null, ok(PARITY), calls))).status, 401);
  assert.equal((await getCodeRuleParity(deps("DESIGNER", ok(PARITY), calls))).status, 403);
  assert.equal((await getCodeRuleParity(deps("UNKNOWN", ok(PARITY), calls))).status, 403);
  assert.equal(calls.length, 0);
  assert.equal(roleMayCallApi("DESIGNER", "/api/code/rule-parity", "GET"), false);
  for (const role of READ_ROLES) {
    const res = await getCodeRuleParity(deps(role, ok(PARITY), calls));
    assert.equal(res.status, 200, role);
  }
  assert.equal(calls.length, READ_ROLES.length);
  assert.equal(calls[0].url, "http://api.test/api/code/rule-parity");
  assert.equal(calls[0].init.method, "GET");
});

test("upstream refusals pass through and incomplete responses return 502", async () => {
  assert.equal((await getCodeRuleParity(deps("VIEWER", ok({ error: "unauthorized" }, 401)))).status, 401);
  assert.equal((await getCodeRuleParity(deps("VIEWER", ok({ error: "forbidden" }, 403)))).status, 403);
  assert.equal((await getCodeRuleParity(deps("VIEWER", ok({ error: "boom" }, 500)))).status, 500);
  assert.equal((await getCodeRuleParity(deps("VIEWER", ok({})))).status, 502);
  assert.equal((await getCodeRuleParity(deps("VIEWER", ok({ rules: "bad" })))).status, 502);
});
