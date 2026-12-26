/** BFF routes for ownership rules: session, role refusal, body shaping and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { changeRule, listRules } from "@/app/api/ownership-rules/handlers";
import { roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "11111111-1111-4111-8111-111111111111";
const RULE = { id: ID, account_id: ID, resource_id: null, resource_name: "", region: "", resource_type: "", owner: null, created_at: "2026-12-20T10:00:00Z" };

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
const req = (body?: unknown) => new Request("http://x", { method: "POST", ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });

test("reading needs a session; changing needs a role that may assign; the API is not called otherwise", async () => {
  const calls: Call[] = [];
  assert.equal((await listRules(deps(null, ok({}), calls))).status, 401);
  assert.equal((await changeRule(req({}), "POST", "", deps(null, ok({}), calls))).status, 401);
  for (const role of ["VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    for (const m of ["POST", "PUT", "DELETE"] as const) {
      assert.equal((await changeRule(req({ owner_id: "u", region: "x" }), m, ID, deps(role, ok(RULE), calls))).status, 403, `${role} ${m}`);
    }
  }
  assert.equal(calls.length, 0);
  assert.equal(roleMayCallApi("DESIGNER", "/api/ownership-rules"), false);
  for (const role of ["ADMIN", "VIEWER", "AUDITOR"]) assert.equal((await listRules(deps(role, ok({ rules: [RULE] })))).status, 200, role);
});

test("only the known fields travel", async () => {
  const calls: Call[] = [];
  const d = deps("SECOPS", ok(RULE, 201), calls);
  assert.equal((await changeRule(req({ owner_id: "u1", account_id: ID, region: " eu-west-1 ", tenant_id: "other" }), "POST", "", d)).status, 201);
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { owner_id: "u1", account_id: ID, region: "eu-west-1" });
  assert.equal((await changeRule(req({ owner_id: "u2", region: "x" }), "PUT", ID, d)).status, 201);
  assert.equal(calls[1].url, `http://api.test/api/ownership-rules/${ID}`);
  assert.deepEqual(JSON.parse(calls[1].init.body as string), { owner_id: "u2" });
  assert.equal((await changeRule(req(), "DELETE", ID, deps("ADMIN", ok({ deleted: true }), calls))).status, 200);
  assert.equal(calls[2].init.method, "DELETE");
});

test("bad input is refused here; API refusals pass through; an incomplete answer is not success", async () => {
  const calls: Call[] = [];
  const d = deps("ADMIN", ok(RULE), calls);
  for (const body of ["nope", {}, { owner_id: "u" }, { owner_id: "u", account_id: "1" }, { owner_id: "u", region: "x".repeat(65) }, { owner_id: "", region: "x" }]) {
    assert.equal((await changeRule(req(body), "POST", "", d)).status, 400);
  }
  assert.equal((await changeRule(req({ owner_id: "u" }), "PUT", "x/../y", d)).status, 404);
  assert.equal((await changeRule(req({ owner_id: "x".repeat(10_000) }), "POST", "", d)).status, 413);
  assert.equal(calls.length, 0);
  assert.equal((await changeRule(req({ owner_id: "u", region: "x" }), "POST", "", deps("ADMIN", ok({ error: "rule_exists" }, 409)))).status, 409);
  assert.equal((await changeRule(req(), "DELETE", ID, deps("ADMIN", ok({})))).status, 502);
  assert.equal((await listRules(deps("ADMIN", ok({})))).status, 502);
});
