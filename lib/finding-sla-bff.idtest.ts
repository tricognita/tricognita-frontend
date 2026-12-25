/** BFF routes for the deadline policy: session, role refusal, body shaping and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSlaPolicy, updateSlaPolicy } from "@/app/api/findings/handlers";
import { apiRequiredRoles, roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const PATH = "/api/findings/sla-policy";
const BODY = { version: 0, days: { critical: 1, high: 10, medium: null, low: null, informational: null } };
const SAVED = { ...BODY, version: 1, updatedAt: "2026-12-20T10:00:00Z" };

type Call = { url: string; init: RequestInit };
function deps(role: string | null, answer: () => Response, calls: Call[] = []): UpstreamDeps {
  const session: UpstreamSession | null = role ? { email: "a@x.test", tenantId: "t1", role } : null;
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
const put = (body: unknown) => new Request("http://x", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) });

test("reading needs a session; setting needs ADMIN; the API is not called otherwise", async () => {
  const calls: Call[] = [];
  assert.equal((await getSlaPolicy(deps(null, ok(SAVED), calls))).status, 401);
  assert.equal((await updateSlaPolicy(put(BODY), deps(null, ok(SAVED), calls))).status, 401);
  for (const role of ["SECOPS", "SOC_LEAD", "VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal((await updateSlaPolicy(put(BODY), deps(role, ok(SAVED), calls))).status, 403, role);
    assert.equal(roleMayCallApi(role, PATH, "PUT"), false, role);
    assert.equal(roleMayCallApi(role, PATH, "GET"), true, role);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(apiRequiredRoles(PATH, "PUT"), ["ADMIN"]);
  assert.equal((await getSlaPolicy(deps("VIEWER", ok(SAVED)))).status, 200);
});

test("only the known fields travel, as a PUT with the token", async () => {
  const calls: Call[] = [];
  assert.equal((await updateSlaPolicy(put({ ...BODY, tenant_id: "other" }), deps("ADMIN", ok(SAVED), calls))).status, 200);
  assert.equal(calls[0].url, `http://api.test${PATH}`);
  assert.equal(calls[0].init.method, "PUT");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer jit");
  assert.deepEqual(JSON.parse(calls[0].init.body as string), BODY);
});

test("bad input is refused here; API refusals pass through; an incomplete answer is not success", async () => {
  const calls: Call[] = [];
  const d = deps("ADMIN", ok(SAVED), calls);
  assert.equal((await updateSlaPolicy(put("nope"), d)).status, 400);
  assert.equal((await updateSlaPolicy(put({ ...BODY, days: { ...BODY.days, high: 0 } }), d)).status, 400);
  assert.equal((await updateSlaPolicy(put({ ...BODY, note: "x".repeat(10_000) }), d)).status, 413);
  assert.equal(calls.length, 0);
  for (const [error, status] of [["version_conflict", 409], ["mfa_required", 403]] as const) {
    const res = await updateSlaPolicy(put(BODY), deps("ADMIN", ok({ error }, status)));
    assert.equal(res.status, status);
    assert.equal(((await res.json()) as { error: string }).error, error);
  }
  assert.equal((await updateSlaPolicy(put(BODY), deps("ADMIN", ok({})))).status, 502);
  assert.equal((await getSlaPolicy(deps("ADMIN", ok({})))).status, 502);
});
