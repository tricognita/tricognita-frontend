/**
 * BFF routes for risk exceptions: auth, role refusal, Idempotency-Key and Idempotent-Replayed passthrough, and error mapping.
 * Handlers take injected dependencies, so no server or network is involved.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { approveException, createException, listExceptions, revokeException } from "@/app/api/exceptions/handlers";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "3f2c1a9e-7b4d-4c1e-9a55-0d6a1b2c3d4e";
const KEY = "key-0123456789abcdef"; // gitleaks:allow (test Idempotency-Key, not a secret)
const EXC = { id: ID, controlId: "TC-NET-03", resourceIds: [], reason: "long enough reason", owner: "a@x.test", requestedBy: "a@x.test", createdAt: "2026-12-01T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z", state: "PENDING" };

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
const ok = (body: unknown, status = 200, headers: Record<string, string> = {}) => () => Response.json(body, { status, headers });
const post = (body: unknown, headers: Record<string, string> = { "Idempotency-Key": KEY }) =>
  new Request("http://x/api/exceptions", { method: "POST", headers, body: JSON.stringify(body) });
const draft = { controlId: "TC-NET-03", resourceIds: ["res-0123456789ab"], reason: "long enough reason", expiresAt: "2027-01-01T00:00:00Z" };

test("no session is 401 on every route and the API is never called", async () => {
  const calls: Call[] = [];
  const d = deps(null, ok([]), calls);
  assert.equal((await listExceptions(new Request("http://x"), d)).status, 401);
  assert.equal((await createException(post(draft), d)).status, 401);
  assert.equal((await approveException(ID, d)).status, 401);
  assert.equal((await revokeException(ID, d)).status, 401);
  assert.equal(calls.length, 0);
});

test("reading is open to a viewer; writing needs ADMIN, SECOPS or SOC_LEAD", async () => {
  const calls: Call[] = [];
  const viewer = deps("VIEWER", ok([EXC]), calls);
  assert.equal((await listExceptions(new Request("http://x"), viewer)).status, 200);
  for (const role of ["VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT"]) {
    const d = deps(role, ok(EXC, 201), calls);
    assert.equal((await createException(post(draft), d)).status, 403, `${role} create`);
    assert.equal((await approveException(ID, d)).status, 403, `${role} approve`);
    assert.equal((await revokeException(ID, d)).status, 403, `${role} revoke`);
  }
  assert.equal(calls.length, 1, "only the viewer's read reached the API");
  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD"]) {
    assert.equal((await createException(post(draft), deps(role, ok(EXC, 201)))).status, 201, role);
  }
});

test("create forwards the Idempotency-Key, only the four fields, and a Bearer token", async () => {
  const calls: Call[] = [];
  const res = await createException(
    new Request("http://x", { method: "POST", headers: { "Idempotency-Key": KEY }, body: JSON.stringify({ ...draft, tenantId: "other", state: "ACTIVE" }) }),
    deps("ADMIN", ok(EXC, 201), calls),
  );
  assert.equal(res.status, 201);
  assert.equal(calls[0].url, "http://api.test/api/exceptions");
  assert.equal(calls[0].init.method, "POST");
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h["Idempotency-Key"], KEY);
  assert.equal(h.Authorization, "Bearer jit");
  assert.deepEqual(JSON.parse(calls[0].init.body as string), draft);
  assert.equal(res.headers.get("Idempotent-Replayed"), null);
});

test("a replayed create keeps the Idempotent-Replayed header", async () => {
  const res = await createException(post(draft), deps("SECOPS", ok(EXC, 201, { "Idempotent-Replayed": "true" })));
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("Idempotent-Replayed"), "true");
  assert.equal(((await res.json()) as { id: string }).id, ID);
});

test("create without a valid Idempotency-Key or a valid body is 400 before the API is called", async () => {
  const calls: Call[] = [];
  const d = deps("ADMIN", ok(EXC, 201), calls);
  assert.equal((await createException(post(draft, {}), d)).status, 400);
  assert.equal((await createException(post(draft, { "Idempotency-Key": "short" }), d)).status, 400);
  assert.equal((await createException(post({ controlId: "x" }), d)).status, 400);
  assert.equal((await createException(post({ ...draft, resourceIds: [1] }), d)).status, 400);
  assert.equal(calls.length, 0);
});

test("API refusals keep their status and wording: 400, 409, 422", async () => {
  const cases: Array<[number, string]> = [
    [400, "expiresAt may be at most 180 days from now"],
    [409, "the requester cannot approve their own exception"],
    [422, "Idempotency-Key reused with a different request"],
  ];
  for (const [status, error] of cases) {
    const res = await createException(post(draft), deps("ADMIN", ok({ error }, status)));
    assert.equal(res.status, status);
    assert.equal(((await res.json()) as { error: string }).error, error);
  }
  const conflict = await approveException(ID, deps("SECOPS", ok({ error: "exception is not pending approval" }, 409)));
  assert.equal(conflict.status, 409);
  assert.equal(((await conflict.json()) as { error: string }).error, "exception is not pending approval");
});

test("approve is POST /approve and revoke is DELETE, on a validated id only", async () => {
  const calls: Call[] = [];
  assert.equal((await approveException(ID.toUpperCase(), deps("ADMIN", ok({ ...EXC, state: "ACTIVE" }), calls))).status, 200);
  assert.equal(calls[0].url, `http://api.test/api/exceptions/${ID}/approve`);
  assert.equal(calls[0].init.method, "POST");
  assert.equal((await revokeException(ID, deps("ADMIN", ok({ ...EXC, state: "REVOKED" }), calls))).status, 200);
  assert.equal(calls[1].url, `http://api.test/api/exceptions/${ID}`);
  assert.equal(calls[1].init.method, "DELETE");
  assert.equal((await revokeException("../admin", deps("ADMIN", ok(EXC), calls))).status, 404);
  assert.equal(calls.length, 2);
});

test("5xx is a generic error, an unreachable API is 502, and an incomplete 2xx is never reported as done", async () => {
  const boom = await createException(post(draft), deps("ADMIN", ok({ error: "pq: secret detail", detail: "stack" }, 500)));
  assert.equal(boom.status, 500);
  assert.doesNotMatch(JSON.stringify(await boom.json()), /secret detail|stack/);

  const down = { ...deps("ADMIN", ok(EXC)), fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch };
  assert.equal((await createException(post(draft), down)).status, 502);

  assert.equal((await createException(post(draft), deps("ADMIN", ok({ nope: true }, 201)))).status, 502);
  assert.equal((await listExceptions(new Request("http://x"), deps("ADMIN", ok({ exceptions: [] })))).status, 502);
});
