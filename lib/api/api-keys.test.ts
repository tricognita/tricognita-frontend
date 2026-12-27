import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  allowedExpiryOptions,
  apiKeyCreateErrorText,
  apiKeyPolicyErrorText,
  apiKeyRotateErrorText,
  defaultExpiryDays,
  fetchApiKeyPolicy,
  mcpClientConfig,
  parsePolicyDraft,
  planApiKeyPolicyUpdate,
  planApiKeyRotate,
  rotateApiKey,
  saveApiKeyPolicy,
  validateApiKeyPolicy,
  validateApiKeyRotation,
  type ApiKeyPolicy,
  type ApiKeyRotationResult,
} from "./api-keys";

const ID = "11111111-1111-4111-8111-111111111111";
const NEW_ID = "22222222-2222-4222-8222-222222222222";
const SECRET = "tck_" + "a".repeat(64);
const POLICY: ApiKeyPolicy = { version: 2, max_expiry_days: 90, updated_at: "2026-12-20T10:00:00Z" };
const ROTATED: ApiKeyRotationResult = {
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

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("policy shape validation accepts Go responses and rejects invalid values", () => {
  assert.equal(validateApiKeyPolicy({ version: 0, max_expiry_days: null, updated_at: null }), null);
  assert.equal(validateApiKeyPolicy(POLICY), null);
  for (const bad of [
    null,
    {},
    { version: -1, max_expiry_days: null, updated_at: null },
    { version: 1, max_expiry_days: 29, updated_at: null },
    { version: 1, max_expiry_days: 366, updated_at: null },
    { version: 1, max_expiry_days: 60.5, updated_at: null },
    { version: 1, max_expiry_days: "90", updated_at: null },
    { version: 1, max_expiry_days: 90 },
    { version: 1, max_expiry_days: 90, updated_at: 123 },
  ]) {
    assert.ok(validateApiKeyPolicy(bad), JSON.stringify(bad));
  }
});

test("policy planning allow-lists only version and max_expiry_days", () => {
  const plan = planApiKeyPolicyUpdate({ ...POLICY, tenant_id: "other" });
  assert.ok(plan.ok);
  if (plan.ok) assert.deepEqual(JSON.parse(plan.body), { version: 2, max_expiry_days: 90 });
  assert.equal(planApiKeyPolicyUpdate({ version: 0, max_expiry_days: null }).ok, true);
  assert.equal(planApiKeyPolicyUpdate({ version: 0, max_expiry_days: 29 }).ok, false);
  assert.equal(planApiKeyPolicyUpdate({ version: 0, max_expiry_days: 366 }).ok, false);
});

test("policy draft parsing keeps empty as no limit and enforces 30..365 whole days", () => {
  assert.deepEqual(parsePolicyDraft(""), { ok: true, maxExpiryDays: null });
  assert.deepEqual(parsePolicyDraft("   "), { ok: true, maxExpiryDays: null });
  assert.deepEqual(parsePolicyDraft("30"), { ok: true, maxExpiryDays: 30 });
  assert.deepEqual(parsePolicyDraft(" 365 "), { ok: true, maxExpiryDays: 365 });
  for (const bad of ["0", "29", "366", "90.5", "-30", "ten", "1e2"]) {
    assert.equal(parsePolicyDraft(bad).ok, false, bad);
  }
});

test("create form expiry options never exceed the organisation policy", () => {
  assert.deepEqual(
    allowedExpiryOptions(null).map((o) => o.days),
    [30, 90, 365, 0],
  );
  assert.deepEqual(
    allowedExpiryOptions(365).map((o) => o.days),
    [30, 90, 365],
  );
  assert.deepEqual(
    allowedExpiryOptions(90).map((o) => o.days),
    [30, 90],
  );
  assert.deepEqual(
    allowedExpiryOptions(60).map((o) => o.days),
    [30, 60],
  );
  assert.deepEqual(
    allowedExpiryOptions(30).map((o) => o.days),
    [30],
  );
  assert.equal(defaultExpiryDays(null), 90);
  assert.equal(defaultExpiryDays(60), 60);
  assert.equal(defaultExpiryDays(30), 30);
});

test("rotation validation and planning enforce UUIDs, grace hours and secret format", () => {
  assert.equal(validateApiKeyRotation(ROTATED), null);
  assert.ok(validateApiKeyRotation({ ...ROTATED, key: "not-a-secret" }));
  assert.ok(validateApiKeyRotation({ ...ROTATED, grace_hours: 169 }));
  assert.ok(validateApiKeyRotation({ ...ROTATED, rotated_from: "" }));

  for (const h of [0, 24, 72, 168] as const) {
    const plan = planApiKeyRotate(ID, { grace_hours: h, tenant_id: "other" });
    assert.ok(plan.ok);
    if (plan.ok) {
      assert.equal(plan.path, `/api/api-keys/${ID}/rotate`);
      assert.deepEqual(JSON.parse(plan.body), { grace_hours: h });
    }
  }
  const badId = planApiKeyRotate("../policy", { grace_hours: 24 });
  assert.equal(badId.ok, false);
  if (!badId.ok) assert.equal(badId.status, 404);
  for (const h of [-1, 169, 24.5, "24", null, undefined]) {
    const bad = planApiKeyRotate(ID, { grace_hours: h });
    assert.equal(bad.ok, false, String(h));
    if (!bad.ok) assert.equal(bad.status, 400);
  }
});

test("client helpers send exact paths, methods and bodies and reject incomplete answers", async () => {
  const calls: Array<[string, string | undefined, unknown]> = [];
  let reply: unknown = POLICY;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([String(input), init?.method, init?.body ? JSON.parse(init.body as string) : null]);
    return Response.json(reply);
  }) as typeof fetch;

  assert.deepEqual(await fetchApiKeyPolicy(), POLICY);
  assert.deepEqual(await saveApiKeyPolicy(2, 90), POLICY);
  reply = ROTATED;
  assert.deepEqual(await rotateApiKey(ID, 72), ROTATED);
  assert.deepEqual(calls[0], ["/api/api-keys/policy", undefined, null]);
  assert.deepEqual(calls[1], ["/api/api-keys/policy", "PUT", { version: 2, max_expiry_days: 90 }]);
  assert.deepEqual(calls[2], [`/api/api-keys/${ID}/rotate`, "POST", { grace_hours: 72 }]);

  reply = {};
  await assert.rejects(fetchApiKeyPolicy());
  await assert.rejects(saveApiKeyPolicy(2, 90));
  await assert.rejects(rotateApiKey(ID, 24));
});

test("refusal messages explain conflicts, MFA requirements, and unknown outcomes honestly", () => {
  assert.match(apiKeyPolicyErrorText(new ApiError(409, "x", "version_conflict")), /Someone else/);
  assert.match(apiKeyPolicyErrorText(new ApiError(403, "x", "mfa_required")), /two-step/);
  assert.match(apiKeyPolicyErrorText(new ApiError(502, "x")), /could not confirm/);

  assert.match(apiKeyRotateErrorText(new ApiError(403, "x", "mfa_required")), /two-step/);
  assert.match(apiKeyRotateErrorText(new ApiError(409, "x", "api_key_already_rotated")), /already been rotated/);
  assert.match(apiKeyRotateErrorText(new ApiError(409, "x", "api_key_expired")), /expired/);
  assert.match(apiKeyRotateErrorText(new ApiError(409, "x", "api_key_revoked")), /revoked/);
  assert.match(apiKeyRotateErrorText(new ApiError(409, "active API key limit reached")), /limit/);
  assert.match(apiKeyRotateErrorText(new ApiError(502, "x")), /could not confirm/);

  assert.match(apiKeyCreateErrorText(new ApiError(400, "expiry_exceeds_policy", "expiry_exceeds_policy"), "ci"), /limit/);
  assert.match(apiKeyCreateErrorText(new ApiError(504, "timeout"), "ci"), /may still have been created/);
});

test("MCP config uses configured host or example.com with a placeholder key", () => {
  const configured = mcpClientConfig("https://api.example.com");
  assert.equal(configured.endpoint, "https://api.example.com/api/v1/mcp");
  assert.deepEqual(JSON.parse(configured.configJson), {
    mcpServers: {
      tricognita: {
        url: "https://api.example.com/api/v1/mcp",
        headers: { Authorization: "Bearer YOUR_API_KEY" },
      },
    },
  });

  const missing = mcpClientConfig(null);
  assert.equal(missing.endpoint, null);
  assert.equal(missing.exampleUrl, "https://api.example.com/api/v1/mcp");
  assert.match(missing.configJson, /YOUR_API_KEY/);
});
