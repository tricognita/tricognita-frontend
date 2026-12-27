/** BFF routes for API key lifetime policy and rotation: session, role, MFA, shaping, no-store, error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getApiKeyPolicy, rotateApiKeyHandler, updateApiKeyPolicy } from "@/app/api/api-keys/handlers";
import { apiRequiredRoles, roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "11111111-1111-4111-8111-111111111111";
const NEW_ID = "22222222-2222-4222-8222-222222222222";
const SECRET = "tck_" + "b".repeat(64);
const POLICY_PATH = "/api/api-keys/policy";
const POLICY_BODY = { version: 0, max_expiry_days: 90 };
const POLICY_SAVED = { version: 1, max_expiry_days: 90, updated_at: "2026-12-20T10:00:00Z" };
const ROTATED = {
  id: NEW_ID,
  key: SECRET,
  key_prefix: SECRET.slice(0, 12),
  name: "ci-reader",
  scopes: ["scan:read", "alert:read"],
  expiry_days: 90,
  expires_at: "2027-03-20T10:00:00Z",
  policy_capped: false,
  rotated_from: ID,
  old_expires_at: "2026-12-21T10:00:00Z",
  grace_hours: 24,
};

type Call = { url: string; init: RequestInit };
function deps(
  role: string | null,
  answer: () => Response,
  calls: Call[] = [],
  mfa = true,
): UpstreamDeps {
  const session: UpstreamSession | null = role ? { email: "admin@example.com", tenantId: "t1", role, mfa } : null;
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
const jsonReq = (method: string, body: unknown) =>
  new Request("http://x", {
    method,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("policy GET/PUT and rotate enforce session, ADMIN role, and MFA on writes without calling Go", async () => {
  const calls: Call[] = [];
  assert.equal((await getApiKeyPolicy(deps(null, ok(POLICY_SAVED), calls))).status, 401);
  assert.equal((await updateApiKeyPolicy(jsonReq("PUT", POLICY_BODY), deps(null, ok(POLICY_SAVED), calls))).status, 401);
  assert.equal((await rotateApiKeyHandler(jsonReq("POST", { grace_hours: 24 }), ID, deps(null, ok(ROTATED, 201), calls))).status, 401);

  for (const role of ["SECOPS", "SOC_LEAD", "VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal((await getApiKeyPolicy(deps(role, ok(POLICY_SAVED), calls))).status, 403, `GET ${role}`);
    assert.equal((await updateApiKeyPolicy(jsonReq("PUT", POLICY_BODY), deps(role, ok(POLICY_SAVED), calls))).status, 403, `PUT ${role}`);
    assert.equal(
      (await rotateApiKeyHandler(jsonReq("POST", { grace_hours: 24 }), ID, deps(role, ok(ROTATED, 201), calls))).status,
      403,
      `rotate ${role}`,
    );
    assert.equal(roleMayCallApi(role, POLICY_PATH, "PUT"), false, role);
    assert.equal(roleMayCallApi(role, `/api/api-keys/${ID}/rotate`, "POST"), false, role);
  }

  const noMfaPolicy = await updateApiKeyPolicy(jsonReq("PUT", POLICY_BODY), deps("ADMIN", ok(POLICY_SAVED), calls, false));
  assert.equal(noMfaPolicy.status, 403);
  assert.equal(((await noMfaPolicy.json()) as { error: string }).error, "mfa_required");

  const noMfaRotate = await rotateApiKeyHandler(
    jsonReq("POST", { grace_hours: 24 }),
    ID,
    deps("ADMIN", ok(ROTATED, 201), calls, false),
  );
  assert.equal(noMfaRotate.status, 403);
  assert.equal(((await noMfaRotate.json()) as { error: string }).error, "mfa_required");

  assert.equal(calls.length, 0);
  assert.deepEqual(apiRequiredRoles(POLICY_PATH, "PUT"), ["ADMIN"]);
  assert.deepEqual(apiRequiredRoles(`/api/api-keys/${ID}/rotate`, "POST"), ["ADMIN"]);
});

test("policy GET/PUT forward only allow-listed fields and set no-store headers", async () => {
  const calls: Call[] = [];
  const getRes = await getApiKeyPolicy(deps("ADMIN", ok(POLICY_SAVED), calls));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("cache-control"), "no-store, private");

  const putRes = await updateApiKeyPolicy(
    jsonReq("PUT", { ...POLICY_BODY, tenant_id: "other" }),
    deps("ADMIN", ok(POLICY_SAVED), calls),
  );
  assert.equal(putRes.status, 200);
  assert.equal(putRes.headers.get("cache-control"), "no-store, private");
  assert.equal(calls[1].url, `http://api.test${POLICY_PATH}`);
  assert.equal(calls[1].init.method, "PUT");
  assert.deepEqual(JSON.parse(calls[1].init.body as string), POLICY_BODY);
});

test("rotate forwards only grace_hours, preserves 201 and sets no-store headers", async () => {
  const calls: Call[] = [];
  const res = await rotateApiKeyHandler(
    jsonReq("POST", { grace_hours: 72, tenant_id: "other" }),
    ID,
    deps("ADMIN", ok(ROTATED, 201), calls),
  );
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("cache-control"), "no-store, private");
  assert.equal(res.headers.get("pragma"), "no-cache");
  assert.equal(calls[0].url, `http://api.test/api/api-keys/${ID}/rotate`);
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { grace_hours: 72 });
});

test("bad inputs are refused locally, API refusals pass through, and malformed 2xx answers become 502", async () => {
  const calls: Call[] = [];
  const d = deps("ADMIN", ok(POLICY_SAVED), calls);
  assert.equal((await updateApiKeyPolicy(jsonReq("PUT", "nope"), d)).status, 400);
  assert.equal((await updateApiKeyPolicy(jsonReq("PUT", { version: 0, max_expiry_days: 29 }), d)).status, 400);
  assert.equal((await updateApiKeyPolicy(jsonReq("PUT", { version: 0, max_expiry_days: 366 }), d)).status, 400);
  assert.equal((await updateApiKeyPolicy(jsonReq("PUT", { version: 0, pad: "x".repeat(5000) }), d)).status, 413);
  assert.equal((await rotateApiKeyHandler(jsonReq("POST", { grace_hours: 24 }), "../policy", d)).status, 404);
  assert.equal((await rotateApiKeyHandler(jsonReq("POST", { grace_hours: -1 }), ID, d)).status, 400);
  assert.equal((await rotateApiKeyHandler(jsonReq("POST", { grace_hours: 169 }), ID, d)).status, 400);
  assert.equal((await rotateApiKeyHandler(jsonReq("POST", { pad: "x".repeat(5000) }), ID, d)).status, 413);
  assert.equal(calls.length, 0);

  for (const [error, status] of [["version_conflict", 409], ["mfa_required", 403]] as const) {
    const res = await updateApiKeyPolicy(jsonReq("PUT", POLICY_BODY), deps("ADMIN", ok({ error }, status)));
    assert.equal(res.status, status);
    assert.equal(((await res.json()) as { error: string }).error, error);
  }
  for (const [error, status] of [
    ["api_key_already_rotated", 409],
    ["api_key_revoked", 409],
    ["api_key_expired", 409],
    ["mfa_required", 403],
    ["key not found", 404],
  ] as const) {
    const res = await rotateApiKeyHandler(jsonReq("POST", { grace_hours: 24 }), ID, deps("ADMIN", ok({ error }, status)));
    assert.equal(res.status, status);
    assert.equal(((await res.json()) as { error: string }).error, error);
  }

  assert.equal((await getApiKeyPolicy(deps("ADMIN", ok({})))).status, 502);
  assert.equal((await updateApiKeyPolicy(jsonReq("PUT", POLICY_BODY), deps("ADMIN", ok({})))).status, 502);
  assert.equal(
    (await rotateApiKeyHandler(jsonReq("POST", { grace_hours: 24 }), ID, deps("ADMIN", ok({ ...ROTATED, key: "bad" }, 201)))).status,
    502,
  );
});
