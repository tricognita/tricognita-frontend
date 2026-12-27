import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  aiSettingsErrorText,
  explainErrorText,
  isAiExplainEnabled,
  planAiExplainSettingsUpdate,
  planExplainRequest,
  questionLength,
  resolveStatementReferences,
  validateAiExplainSettings,
  validateFindingExplanation,
  verdictControlStatusLabel,
  verdictEvidenceStateLabel,
  verdictStatusLabel,
  type AiExplainSettings,
  type FindingExplanation,
} from "./finding-explain";

const ID = "11111111-1111-4111-8111-111111111111";

const SETTINGS: AiExplainSettings = {
  enabled: true,
  provider_configured: true,
  provider: "bedrock",
  model: "example-model",
  disclosure: "Masked finding fields are sent to bedrock (model example-model).",
  updated_at: "2026-12-20T10:00:00Z",
};

const EXPLANATION: FindingExplanation = {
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
  statements: [{ text: "The bucket allows public access in account 123456789012.", refs: ["R1", "R2"] }],
  references: [
    { id: "R1", kind: "finding", label: "Public bucket" },
    { id: "R2", kind: "graph_neighbour", label: "attached_to AwsIamRole" },
  ],
  guardrails: {
    toolsEnabled: false,
    droppedStatements: 0,
    droppedInvalidRefs: 0,
    droppedPassedClaims: 0,
  },
  promptHash: "abc123",
  generatedAt: "2026-12-20T10:00:00Z",
};

test("validators accept complete payloads and reject incomplete shapes", () => {
  assert.equal(validateAiExplainSettings(SETTINGS), null);
  assert.equal(validateAiExplainSettings({ ...SETTINGS, updated_at: null }), null);
  assert.notEqual(validateAiExplainSettings({}), null);
  assert.notEqual(validateAiExplainSettings({ ...SETTINGS, enabled: "yes" }), null);
  assert.notEqual(validateAiExplainSettings({ ...SETTINGS, disclosure: undefined }), null);

  assert.equal(validateFindingExplanation(EXPLANATION), null);
  assert.notEqual(validateFindingExplanation({}), null);
  assert.notEqual(validateFindingExplanation({ ...EXPLANATION, statements: [] }), null);
  assert.notEqual(validateFindingExplanation({ ...EXPLANATION, statements: [{ text: "x", refs: [] }] }), null);
  assert.notEqual(validateFindingExplanation({ ...EXPLANATION, verdict: { status: "open" } }), null);
  assert.notEqual(validateFindingExplanation({ ...EXPLANATION, guardrails: { toolsEnabled: "no" } }), null);
});

test("isAiExplainEnabled requires both provider_configured and enabled", () => {
  assert.equal(isAiExplainEnabled(SETTINGS), true);
  assert.equal(isAiExplainEnabled({ ...SETTINGS, enabled: false }), false);
  assert.equal(isAiExplainEnabled({ ...SETTINGS, provider_configured: false }), false);
  assert.equal(isAiExplainEnabled(null), false);
});

test("request planners validate strictly and drop unknown fields", () => {
  assert.deepEqual(planAiExplainSettingsUpdate({ enabled: true, tenant_id: "other" }), {
    ok: true,
    path: "/api/findings/ai-settings",
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(planAiExplainSettingsUpdate({ enabled: "true" }).ok, false);
  assert.equal(planAiExplainSettingsUpdate({}).ok, false);

  assert.deepEqual(planExplainRequest(ID, ""), {
    ok: true,
    path: `/api/findings/${ID}/explain`,
    body: JSON.stringify({}),
  });
  assert.deepEqual(planExplainRequest(ID, JSON.stringify({ question: "  Why is it open?  ", extra: "drop" })), {
    ok: true,
    path: `/api/findings/${ID}/explain`,
    body: JSON.stringify({ question: "Why is it open?" }),
  });
  assert.deepEqual(planExplainRequest(ID, JSON.stringify({ question: "   " })), {
    ok: true,
    path: `/api/findings/${ID}/explain`,
    body: JSON.stringify({}),
  });
  const ok300 = "é".repeat(300);
  assert.equal(questionLength(ok300), 300);
  assert.equal(planExplainRequest(ID, JSON.stringify({ question: ok300 })).ok, true);
  assert.equal(planExplainRequest(ID, JSON.stringify({ question: "é".repeat(301) })).ok, false);
  assert.equal(planExplainRequest(ID, JSON.stringify({ question: "bad\0text" })).ok, false);
  assert.equal(planExplainRequest(ID, "not json").ok, false);
  const badId = planExplainRequest("not-a-uuid", "{}");
  assert.equal(badId.ok, false);
  if (!badId.ok) assert.equal(badId.status, 404);
});

test("reference resolution and verdict labels stay honest for unknown and not_assessed values", () => {
  const refs = resolveStatementReferences(["R1", "R2", "R99"], EXPLANATION.references);
  assert.deepEqual(refs, [
    { id: "R1", kind: "finding", label: "Public bucket" },
    { id: "R2", kind: "graph neighbour", label: "attached_to AwsIamRole" },
    { id: "R99", kind: "unknown reference", label: "R99" },
  ]);

  assert.equal(verdictStatusLabel("not_assessed"), "Not assessed");
  assert.equal(verdictStatusLabel(""), "Unknown");
  assert.equal(verdictStatusLabel("custom_state"), "custom_state");
  assert.equal(verdictControlStatusLabel("NOT_ASSESSED"), "Not assessed");
  assert.equal(verdictControlStatusLabel("PASS"), "Pass");
  assert.equal(verdictControlStatusLabel(""), "Unknown");
  assert.equal(verdictEvidenceStateLabel("missing"), "Missing");
  assert.equal(verdictEvidenceStateLabel("unverified"), "Unverified");
  assert.equal(verdictEvidenceStateLabel("not_assessed"), "Not assessed");
  assert.equal(verdictEvidenceStateLabel("other_state"), "other_state");
});

test("all refusals map to plain English words", () => {
  assert.match(explainErrorText(new ApiError(409, "x", "ai_not_configured")), /turned off|no AI provider/i);
  assert.match(explainErrorText(new ApiError(429, "x", "ai_explain_rate_limited")), /Too many explanation requests/i);
  assert.match(explainErrorText(new ApiError(422, "x", "ai_response_refused")), /safety checks/i);
  assert.match(explainErrorText(new ApiError(502, "x", "backend_error")), /provider is unavailable/i);
  assert.match(explainErrorText(new ApiError(502, "x", "backend_unreachable")), /provider is unavailable/i);
  assert.match(explainErrorText(new ApiError(503, "x", "audit_unavailable")), /auditing is unavailable/i);
  assert.match(explainErrorText(new ApiError(503, "x", "backend_error")), /auditing is unavailable/i);
  assert.match(explainErrorText(new ApiError(400, "x", "invalid_question")), /300 characters/);
  assert.match(explainErrorText(new ApiError(404, "x", "not_found")), /no longer exists/i);
  assert.match(explainErrorText(new ApiError(504, "x", "backend_timeout")), /timed out/i);

  assert.match(aiSettingsErrorText(new ApiError(403, "x", "mfa_required")), /two-step verification/i);
  assert.match(aiSettingsErrorText(new ApiError(403, "x", "organisation_admin_only")), /administrator/i);
  assert.match(aiSettingsErrorText(new ApiError(503, "x", "audit_unavailable")), /auditing is unavailable/i);
  assert.match(aiSettingsErrorText(new Error("offline")), /could not confirm/i);
});
