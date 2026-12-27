/** BFF route for GET /api/findings/{id}/ticket: session, role checks, UUID validation, and response checks. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getFindingTicket } from "@/app/api/findings/handlers";
import { apiRequiredRoles, roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "11111111-1111-4111-8111-111111111111";
const PATH = `/api/findings/${ID}/ticket`;

const RESPONSE = {
  findingId: ID,
  findingStatus: "open",
  link: "https://tickets.example.com/browse/EX-1",
  key: "EX-1",
  status: "Open",
  statusGroup: "open",
  state: "ok",
  lastReadAt: "2026-12-20T10:00:00Z",
  lastGoodReadAt: "2026-12-20T10:00:00Z",
  mismatch: false,
  tickets: [
    {
      routeId: "22222222-2222-4222-8222-222222222222",
      routeType: "jira",
      link: "https://tickets.example.com/browse/EX-1",
      key: "EX-1",
      externalId: "EX-1",
      status: "Open",
      statusGroup: "open",
      state: "ok",
      lastReadAt: "2026-12-20T10:00:00Z",
      lastGoodReadAt: "2026-12-20T10:00:00Z",
      fixedCommentStatus: "none",
      fixedCommentAt: null,
      mismatch: false,
    },
  ],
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
const ok = (body: unknown, status = 200) => () => Response.json(body, { status });

test("unauthenticated and disallowed callers stop before Go is called", async () => {
  const calls: Call[] = [];
  assert.equal((await getFindingTicket(ID, deps(null, ok(RESPONSE), calls))).status, 401);
  assert.equal((await getFindingTicket(ID, deps("UNKNOWN_ROLE", ok(RESPONSE), calls))).status, 403);
  assert.equal((await getFindingTicket("bad-id", deps("VIEWER", ok(RESPONSE), calls))).status, 404);
  assert.equal(calls.length, 0);
});

test("matches neighbouring finding read permissions and sends no-store responses", async () => {
  assert.deepEqual(apiRequiredRoles(PATH, "GET"), apiRequiredRoles(`/api/findings/${ID}`, "GET"));
  for (const role of ["ADMIN", "SECOPS", "AUDITOR", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "CLIENT", "VIEWER"]) {
    assert.equal(roleMayCallApi(role, PATH, "GET"), true, role);
    const res = await getFindingTicket(ID, deps(role, ok(RESPONSE)));
    assert.equal(res.status, 200, role);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  }
  assert.equal(roleMayCallApi("DESIGNER", PATH, "GET"), true);
});

test("lowercases UUID upstream, passes through 404, and turns incomplete bodies into 502", async () => {
  const calls: Call[] = [];
  const res = await getFindingTicket(ID.toUpperCase(), deps("VIEWER", ok(RESPONSE), calls));
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, `http://api.test${PATH}`);
  assert.equal(calls[0].init.method, "GET");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer jit");

  assert.equal((await getFindingTicket(ID, deps("VIEWER", ok({ error: "finding not found" }, 404)))).status, 404);
  assert.equal((await getFindingTicket(ID, deps("VIEWER", ok({})))).status, 502);
});
