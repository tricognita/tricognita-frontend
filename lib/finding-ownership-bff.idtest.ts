/**
 * BFF routes for finding ownership: session, role refusal, body shaping and error passthrough. Handlers take injected
 * dependencies, so no server or network is involved.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { listAssignees, updateOwnership } from "@/app/api/findings/handlers";
import { apiRequiredRoles, roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "3f2c1a9e-7b4d-4c1e-9a55-0d6a1b2c3d4e";
const BODY = { owner_id: "u-1", due_date: null, note: "n", version: 0 };
const SAVED = {
  id: ID, account: { id: "a", ref: "r" }, checkId: "c", severity: "high", status: "open", lastAssessment: "FAIL",
  resource: { id: "r" }, firstSeenAt: "2026-12-01T00:00:00Z", lastSeenAt: "2026-12-02T00:00:00Z", ownership: null,
};
const WRITERS = ["ADMIN", "SECOPS", "SOC_LEAD"];
const OTHERS = ["VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"];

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

test("no session is 401 and the API is never called", async () => {
  const calls: Call[] = [];
  const d = deps(null, ok({}), calls);
  assert.equal((await updateOwnership(put(BODY), ID, d)).status, 401);
  assert.equal((await listAssignees(d)).status, 401);
  assert.equal(calls.length, 0);
});

test("assigning and listing people need ADMIN, SECOPS or SOC_LEAD", async () => {
  const calls: Call[] = [];
  for (const role of OTHERS) {
    assert.equal((await updateOwnership(put(BODY), ID, deps(role, ok(SAVED), calls))).status, 403, role);
    assert.equal((await listAssignees(deps(role, ok({ assignees: [] }), calls))).status, 403, role);
  }
  assert.equal(calls.length, 0);
  for (const role of WRITERS) {
    assert.equal((await updateOwnership(put(BODY), ID, deps(role, ok(SAVED)))).status, 200, role);
    assert.equal((await listAssignees(deps(role, ok({ assignees: [] })))).status, 200, role);
  }
});

test("the edge policy matches, and reading findings is unchanged", () => {
  assert.deepEqual(apiRequiredRoles("/api/findings/assignees", "GET"), WRITERS);
  assert.deepEqual(apiRequiredRoles(`/api/findings/${ID}/ownership`, "PUT"), WRITERS);
  assert.ok((apiRequiredRoles(`/api/findings/${ID}`, "GET") as string[]).includes("VIEWER"));
  assert.ok((apiRequiredRoles("/api/findings", "GET") as string[]).includes("VIEWER"));
});

test("only the known fields travel, as a PUT with the token", async () => {
  const calls: Call[] = [];
  await updateOwnership(put({ ...BODY, tenant_id: "other" }), ID.toUpperCase(), deps("ADMIN", ok(SAVED), calls));
  assert.equal(calls[0].url, `http://api.test/api/findings/${ID}/ownership`);
  assert.equal(calls[0].init.method, "PUT");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer jit");
  assert.deepEqual(JSON.parse(calls[0].init.body as string), BODY);
});

test("bad input is refused here; API refusals pass through; an incomplete answer is not success", async () => {
  const calls: Call[] = [];
  const d = deps("ADMIN", ok(SAVED), calls);
  assert.equal((await updateOwnership(put("nope"), ID, d)).status, 400);
  assert.equal((await updateOwnership(put({ version: 0, keep_owner: true, owner_id: "u" }), ID, d)).status, 400);
  assert.equal((await updateOwnership(put({ ...BODY, note: "x".repeat(10_000) }), ID, d)).status, 413);
  assert.equal((await updateOwnership(put(BODY), "nope", d)).status, 404);
  assert.equal(calls.length, 0);
  const conflict = await updateOwnership(put(BODY), ID, deps("ADMIN", ok({ error: "version_conflict" }, 409)));
  assert.equal(conflict.status, 409);
  assert.equal(((await conflict.json()) as { error: string }).error, "version_conflict");
  assert.equal((await updateOwnership(put(BODY), ID, deps("ADMIN", ok({})))).status, 502);
  assert.equal((await listAssignees(deps("ADMIN", ok({ assignees: [{ id: 1 }] })))).status, 502);
});

test("a role outside the list is stopped at the edge, DESIGNER included", () => {
  for (const role of OTHERS) assert.equal(roleMayCallApi(role, "/api/findings/assignees", "GET"), false, role);
  for (const role of WRITERS) assert.equal(roleMayCallApi(role, "/api/findings/assignees", "GET"), true, role);
});

test("the size limit counts bytes", async () => {
  const calls: Call[] = [];
  const res = await updateOwnership(put({ ...BODY, note: "\u4e2d".repeat(4000) }), ID, deps("ADMIN", ok(SAVED), calls));
  assert.equal(res.status, 413);
  assert.equal(calls.length, 0);
});
