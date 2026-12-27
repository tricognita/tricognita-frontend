/** BFF routes for AI explanation settings and finding explanation: session, role, MFA, body cap and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { explainFinding, getAiExplainSettings, updateAiExplainSettings } from "@/app/api/findings/handlers";
import { apiRequiredRoles, requiresFreshLiveness, roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "11111111-1111-4111-8111-111111111111";
const SETTINGS_PATH = "/api/findings/ai-settings";
const EXPLAIN_PATH = `/api/findings/${ID}/explain`;

const SETTINGS = {
  enabled: true,
  provider_configured: true,
  provider: "bedrock",
  model: "example-model",
  disclosure: "Masked finding fields are sent to bedrock (model example-model).",
  updated_at: "2026-12-20T10:00:00Z",
};

const EXPLANATION = {
  findingId: ID,
  verdict: {
    status: "open",
    severity: "high",
    lastAssessment: "assessed",
    notAssessedReason: "",
    controlStatus: "FAIL",
    evidenceState: "recorded",
    source: "database",
  },
  model: { provider: "bedrock", model: "example-model" },
  untrustedDataNotice: "Supplied as untrusted data.",
  statements: [{ text: "Example statement.", refs: ["R1"] }],
  references: [{ id: "R1", kind: "finding", label: "Example bucket" }],
  guardrails: {
    toolsEnabled: false,
    droppedStatements: 0,
    droppedInvalidRefs: 0,
    droppedPassedClaims: 0,
  },
  promptHash: "hash",
  generatedAt: "2026-12-20T10:00:00Z",
};

type Call = { url: string; init: RequestInit };
function deps(role: string | null, answer: () => Response, calls: Call[] = [], mfa = false): UpstreamDeps {
  const session: UpstreamSession | null = role ? { email: "user@example.com", tenantId: "t1", role, mfa } : null;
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
const ok = (body: unknown, status = 200, headers?: Record<string, string>) => () => Response.json(body, { status, headers });
const req = (method: string, body?: unknown) =>
  new Request(`http://x${method === "POST" ? EXPLAIN_PATH : SETTINGS_PATH}`, {
    method,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });

test("session, role and MFA checks stop unauthorised calls before Go is called", async () => {
  const calls: Call[] = [];
  assert.equal((await getAiExplainSettings(deps(null, ok(SETTINGS), calls))).status, 401);
  assert.equal((await updateAiExplainSettings(req("PUT", { enabled: true }), deps(null, ok(SETTINGS), calls))).status, 401);
  assert.equal((await explainFinding(req("POST", {}), ID, deps(null, ok(EXPLANATION), calls))).status, 401);

  for (const role of ["SECOPS", "SOC_LEAD", "VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal((await updateAiExplainSettings(req("PUT", { enabled: true }), deps(role, ok(SETTINGS), calls, true))).status, 403, role);
    assert.equal(roleMayCallApi(role, SETTINGS_PATH, "PUT"), false, role);
  }
  const noMfa = await updateAiExplainSettings(req("PUT", { enabled: true }), deps("ADMIN", ok(SETTINGS), calls, false));
  assert.equal(noMfa.status, 403);
  assert.equal(((await noMfa.json()) as { error: string }).error, "mfa_required");
  assert.equal(calls.length, 0);

  assert.equal(roleMayCallApi("DESIGNER", SETTINGS_PATH, "GET"), false);
  assert.equal(roleMayCallApi("DESIGNER", EXPLAIN_PATH, "POST"), false);
  assert.deepEqual(apiRequiredRoles(SETTINGS_PATH, "PUT"), ["ADMIN"]);
  assert.equal(requiresFreshLiveness(SETTINGS_PATH, "PUT"), true);
  assert.equal(requiresFreshLiveness(EXPLAIN_PATH, "POST"), true);

  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "AUDITOR", "VIEWER"]) {
    const sr = await getAiExplainSettings(deps(role, ok(SETTINGS)));
    assert.equal(sr.status, 200, role);
    assert.equal(sr.headers.get("Cache-Control"), "private, no-store");
    const er = await explainFinding(req("POST", {}), ID, deps(role, ok(EXPLANATION)));
    assert.equal(er.status, 200, role);
    assert.equal(er.headers.get("Cache-Control"), "private, no-store");
  }
});

test("only known fields travel upstream", async () => {
  const calls: Call[] = [];
  const putRes = await updateAiExplainSettings(
    req("PUT", { enabled: false, tenant_id: "other" }),
    deps("ADMIN", ok({ ...SETTINGS, enabled: false }), calls, true),
  );
  assert.equal(putRes.status, 200);
  assert.equal(putRes.headers.get("Cache-Control"), "private, no-store");
  assert.equal(calls[0].url, `http://api.test${SETTINGS_PATH}`);
  assert.equal(calls[0].init.method, "PUT");
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { enabled: false });

  const postRes = await explainFinding(
    req("POST", { question: "  Why?  ", tenant_id: "other" }),
    ID,
    deps("VIEWER", ok(EXPLANATION), calls),
  );
  assert.equal(postRes.status, 200);
  assert.equal(calls[1].url, `http://api.test${EXPLAIN_PATH}`);
  assert.equal(calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].init.body as string), { question: "Why?" });

  const emptyRes = await explainFinding(req("POST"), ID, deps("VIEWER", ok(EXPLANATION), calls));
  assert.equal(emptyRes.status, 200);
  assert.deepEqual(JSON.parse(calls[2].init.body as string), {});
});

test("bad input is refused here; API refusals pass through; incomplete answers fail with 502", async () => {
  const calls: Call[] = [];
  const admin = deps("ADMIN", ok(SETTINGS), calls, true);
  for (const body of ["nope", {}, { enabled: "true" }]) {
    assert.equal((await updateAiExplainSettings(req("PUT", body), admin)).status, 400);
  }
  assert.equal((await updateAiExplainSettings(req("PUT", { enabled: true, pad: "x".repeat(3000) }), admin)).status, 413);
  assert.equal((await explainFinding(req("POST", {}), "bad-id", admin)).status, 404);
  for (const body of ["nope", "[]", { question: "x".repeat(301) }, { question: "a\0b" }]) {
    assert.equal((await explainFinding(req("POST", body), ID, admin)).status, 400);
  }
  assert.equal((await explainFinding(req("POST", { question: "x".repeat(3000) }), ID, admin)).status, 413);
  assert.equal(calls.length, 0);

  for (const [error, status] of [
    ["ai_not_configured", 409],
    ["ai_explain_rate_limited", 429],
    ["ai_response_refused", 422],
  ] as const) {
    const res = await explainFinding(
      req("POST", {}),
      ID,
      deps("VIEWER", ok({ error }, status, status === 429 ? { "Retry-After": "60" } : undefined)),
    );
    assert.equal(res.status, status);
    assert.equal(((await res.json()) as { error: string }).error, error);
    if (status === 429) assert.equal(res.headers.get("Retry-After"), "60");
  }

  const mfaRes = await updateAiExplainSettings(req("PUT", { enabled: true }), deps("ADMIN", ok({ error: "mfa_required" }, 403), [], true));
  assert.equal(mfaRes.status, 403);
  assert.equal(((await mfaRes.json()) as { error: string }).error, "mfa_required");

  assert.equal((await getAiExplainSettings(deps("ADMIN", ok({})))).status, 502);
  assert.equal((await updateAiExplainSettings(req("PUT", { enabled: true }), deps("ADMIN", ok({}), [], true))).status, 502);
  assert.equal((await explainFinding(req("POST", {}), ID, deps("VIEWER", ok({})))).status, 502);
});
