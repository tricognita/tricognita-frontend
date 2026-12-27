/** BFF routes for custom compliance frameworks: session, ADMIN+MFA refusal, shaping, limits and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { changeCustomFramework, getCustomFramework, listCustomFrameworks } from "@/app/api/compliance/custom-frameworks/handlers";
import { CF_MAX_BODY_BYTES, CUSTOM_FRAMEWORKS_PATH } from "@/lib/api/custom-frameworks";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "11111111-1111-4111-8111-111111111111";
const LIST_ITEM = {
  id: ID,
  name: "Example framework",
  version: "1.0",
  description: "",
  requirements_count: 0,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
};
const DETAIL = {
  id: ID,
  name: "Example framework",
  version: "1.0",
  description: "",
  sections: [],
  summary: {
    requirements_total: 0,
    requirements_passing: 0,
    requirements_failing: 0,
    requirements_drifted: 0,
    requirements_not_assessed: 0,
  },
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
};

type Call = { url: string; init: RequestInit };
function deps(session: UpstreamSession | null, answer: () => Response, calls: Call[] = []): UpstreamDeps {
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
const req = (body?: unknown) =>
  new Request("http://x", {
    method: "POST",
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });

const adminMfa: UpstreamSession = { email: "admin@example.com", tenantId: "t1", role: "ADMIN", mfa: true };
const adminNoMfa: UpstreamSession = { email: "admin@example.com", tenantId: "t1", role: "ADMIN", mfa: false };

test("reading needs a session; mutating needs ADMIN with MFA; upstream is never called otherwise", async () => {
  const calls: Call[] = [];
  assert.equal((await listCustomFrameworks(deps(null, ok({}), calls))).status, 401);
  assert.equal((await getCustomFramework(ID, deps(null, ok({}), calls))).status, 401);
  assert.equal((await changeCustomFramework(req({ name: "A" }), "POST", "", deps(null, ok({}), calls))).status, 401);

  for (const role of ["SECOPS", "AUDITOR", "VIEWER", "DEVSECOPS", "SOC_LEAD", "CLOUD_ENGINEER", "CLIENT"]) {
    const s: UpstreamSession = { email: "u@example.com", tenantId: "t1", role, mfa: true };
    for (const m of ["POST", "PUT", "DELETE"] as const) {
      assert.equal((await changeCustomFramework(req({ name: "A" }), m, ID, deps(s, ok(DETAIL), calls))).status, 403, `${role} ${m}`);
    }
    assert.equal((await listCustomFrameworks(deps(s, ok({ frameworks: [LIST_ITEM] })))).status, 200, `${role} GET list`);
    assert.equal((await getCustomFramework(ID, deps(s, ok(DETAIL)))).status, 200, `${role} GET detail`);
  }

  for (const m of ["POST", "PUT", "DELETE"] as const) {
    const res = await changeCustomFramework(req({ name: "A" }), m, ID, deps(adminNoMfa, ok(DETAIL), calls));
    assert.equal(res.status, 403, `ADMIN without MFA ${m}`);
    assert.equal(((await res.json()) as { error?: string }).error, "mfa_required");
  }
  assert.equal(calls.length, 0);
});

test("only known fields travel upstream for POST, PUT and DELETE", async () => {
  const calls: Call[] = [];
  const d = deps(adminMfa, ok(DETAIL, 201), calls);
  assert.equal((await changeCustomFramework(req({ name: " My FW ", version: "1", description: "", sections: [] }), "POST", "", d)).status, 201);
  assert.equal(calls[0].url, `http://api.test${CUSTOM_FRAMEWORKS_PATH}`);
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { name: "My FW", version: "1", description: "", sections: [] });

  assert.equal((await changeCustomFramework(req({ name: "Updated" }), "PUT", ID, d)).status, 201);
  assert.equal(calls[1].url, `http://api.test${CUSTOM_FRAMEWORKS_PATH}/${ID}`);
  assert.equal(calls[1].init.method, "PUT");

  assert.equal((await changeCustomFramework(req(), "DELETE", ID, deps(adminMfa, ok({ deleted: true }), calls))).status, 200);
  assert.equal(calls[2].init.method, "DELETE");
});

test("bad ids, unknown fields, bad JSON and oversized bodies are rejected; refusals pass through; incomplete answers fail", async () => {
  const calls: Call[] = [];
  const d = deps(adminMfa, ok(DETAIL), calls);
  assert.equal((await getCustomFramework("not-a-uuid", d)).status, 404);
  assert.equal((await changeCustomFramework(req({ name: "A" }), "PUT", "x/../y", d)).status, 404);
  assert.equal((await changeCustomFramework(req("not json"), "POST", "", d)).status, 400);
  assert.equal((await changeCustomFramework(req({ name: "A", tenant_id: "other" }), "POST", "", d)).status, 400);
  assert.equal((await changeCustomFramework(req("x".repeat(CF_MAX_BODY_BYTES + 1)), "POST", "", d)).status, 413);
  assert.equal(calls.length, 0);

  for (const [status, code] of [[409, "name_taken"], [409, "framework_limit_reached"], [400, "unknown_control_id"]] as const) {
    const res = await changeCustomFramework(req({ name: "A" }), "POST", "", deps(adminMfa, ok({ error: code }, status)));
    assert.equal(res.status, status);
    assert.equal(((await res.json()) as { error?: string }).error, code);
  }
  assert.equal((await changeCustomFramework(req(), "DELETE", ID, deps(adminMfa, ok({})))).status, 502);
  assert.equal((await listCustomFrameworks(deps(adminMfa, ok({})))).status, 502);
});
