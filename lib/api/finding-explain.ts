import { ApiError, apiGet, apiSend } from "./client";

/**
 * AI explanation client, validators, BFF planners, and pure display helpers.
 * Mirrors API/finding_explain.go:
 *   GET  /api/findings/ai-settings
 *   PUT  /api/findings/ai-settings
 *   POST /api/findings/{id}/explain
 *
 * Unknown or not_assessed states are always shown as such, never as safe.
 * All text from the API and model is treated as plain text, never HTML.
 * Answers are never cached or persisted in the browser.
 */

export const AI_EXPLAIN_SETTINGS_PATH = "/api/findings/ai-settings";
export const AI_EXPLAIN_QUESTION_MAX = 300;
export const AI_EXPLAIN_BODY_LIMIT = 2 * 1024;

export function explainPath(findingId: string): string {
  return `/api/findings/${encodeURIComponent(findingId)}/explain`;
}

export interface AiExplainSettings {
  enabled: boolean;
  provider_configured: boolean;
  provider: string;
  model: string;
  disclosure: string;
  updated_at: string | null;
}

export interface ExplainVerdict {
  status: string;
  severity: string;
  lastAssessment: string;
  notAssessedReason: string;
  controlStatus: string;
  evidenceState: string;
  source: string;
}

export interface ExplainReference {
  id: string;
  kind: string;
  label: string;
}

export interface ExplainStatement {
  text: string;
  refs: string[];
}

export interface ExplainModel {
  provider: string;
  model: string;
}

export interface ExplainGuardrails {
  toolsEnabled: boolean;
  droppedStatements: number;
  droppedInvalidRefs: number;
  droppedPassedClaims: number;
}

export interface FindingExplanation {
  findingId: string;
  verdict: ExplainVerdict;
  model: ExplainModel;
  untrustedDataNotice: string;
  statements: ExplainStatement[];
  references: ExplainReference[];
  guardrails: ExplainGuardrails;
  promptHash: string;
  generatedAt: string;
}

// ── helpers & validation ───────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNullableStr = (v: unknown): boolean => v === null || isStr(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Counts Unicode code points to match Go's utf8.RuneCountInString. */
export function questionLength(q: string): number {
  return [...q].length;
}

/** True only when both a provider is configured and the organisation switch is on. */
export function isAiExplainEnabled(settings: AiExplainSettings | null | undefined): boolean {
  return Boolean(settings && settings.provider_configured && settings.enabled);
}

export function validateAiExplainSettings(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!isBool(b.enabled) || !isBool(b.provider_configured)) return "malformed AI explanation settings";
  if (![b.provider, b.model, b.disclosure].every(isStr)) return "malformed AI explanation settings";
  if (!isNullableStr(b.updated_at)) return "malformed updated_at";
  return null;
}

function validateVerdict(v: unknown): string | null {
  if (!isObj(v)) return "missing verdict";
  if (
    ![v.status, v.severity, v.lastAssessment, v.notAssessedReason, v.controlStatus, v.evidenceState, v.source].every(isStr)
  ) {
    return "malformed verdict";
  }
  return null;
}

function validateReference(r: unknown): string | null {
  if (!isObj(r)) return "malformed reference";
  if (![r.id, r.kind, r.label].every(isStr) || r.id === "") return "malformed reference";
  return null;
}

function validateStatement(s: unknown): string | null {
  if (!isObj(s)) return "malformed statement";
  if (!isStr(s.text) || !Array.isArray(s.refs) || s.refs.length === 0 || !s.refs.every(isStr)) {
    return "malformed statement";
  }
  return null;
}

function validateGuardrails(g: unknown): string | null {
  if (!isObj(g)) return "missing guardrails";
  if (!isBool(g.toolsEnabled)) return "malformed guardrails";
  if (![g.droppedStatements, g.droppedInvalidRefs, g.droppedPassedClaims].every(isNonNegInt)) {
    return "malformed guardrails";
  }
  return null;
}

export function validateFindingExplanation(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!isStr(b.findingId) || b.findingId === "") return "missing findingId";
  const vp = validateVerdict(b.verdict);
  if (vp) return vp;
  if (!isObj(b.model) || !isStr(b.model.provider) || !isStr(b.model.model)) return "malformed model";
  if (!isStr(b.untrustedDataNotice) || !isStr(b.promptHash) || !isStr(b.generatedAt)) return "malformed metadata";
  if (!Array.isArray(b.statements) || b.statements.length === 0) return "missing statements";
  for (const s of b.statements) {
    const sp = validateStatement(s);
    if (sp) return sp;
  }
  if (!Array.isArray(b.references)) return "missing references";
  for (const r of b.references) {
    const rp = validateReference(r);
    if (rp) return rp;
  }
  const gp = validateGuardrails(b.guardrails);
  if (gp) return gp;
  return null;
}

// ── BFF request planning ───────────────────────────────────────────────────

export type AiExplainPlan = { ok: true; path: string; body: string } | { ok: false; status: number; message: string };

export function planAiExplainSettingsUpdate(input: unknown): AiExplainPlan {
  if (!isObj(input) || !isBool(input.enabled)) {
    return { ok: false, status: 400, message: "Send {enabled} as true or false." };
  }
  return {
    ok: true,
    path: AI_EXPLAIN_SETTINGS_PATH,
    body: JSON.stringify({ enabled: input.enabled }),
  };
}

export function planExplainRequest(id: string, rawBody: string): AiExplainPlan {
  if (!UUID.test(id)) return { ok: false, status: 404, message: "finding not found" };
  const path = `/api/findings/${id.toLowerCase()}/explain`;
  const trimmedRaw = rawBody.trim();
  if (trimmedRaw === "") {
    return { ok: true, path, body: JSON.stringify({}) };
  }
  let input: unknown;
  try {
    input = JSON.parse(trimmedRaw);
  } catch {
    return { ok: false, status: 400, message: "invalid_body" };
  }
  if (!isObj(input)) return { ok: false, status: 400, message: "invalid_body" };
  if (input.question === undefined) {
    return { ok: true, path, body: JSON.stringify({}) };
  }
  if (!isStr(input.question)) return { ok: false, status: 400, message: "invalid_question" };
  if (input.question.includes("\0") || questionLength(input.question) > AI_EXPLAIN_QUESTION_MAX) {
    return { ok: false, status: 400, message: "invalid_question" };
  }
  const question = input.question.trim();
  return {
    ok: true,
    path,
    body: JSON.stringify(question === "" ? {} : { question }),
  };
}

// ── browser fetchers ───────────────────────────────────────────────────────

export async function fetchAiExplainSettings(): Promise<AiExplainSettings> {
  const body = await apiGet<unknown>(AI_EXPLAIN_SETTINGS_PATH, "AI explanation settings");
  const problem = validateAiExplainSettings(body);
  if (problem) throw new ApiError(502, `AI explanation settings: incomplete answer (${problem})`);
  return body as AiExplainSettings;
}

export async function saveAiExplainSettings(enabled: boolean): Promise<AiExplainSettings> {
  const body = await apiSend<unknown>("PUT", AI_EXPLAIN_SETTINGS_PATH, "change AI explanation settings", { enabled });
  const problem = validateAiExplainSettings(body);
  if (problem) throw new ApiError(502, `AI explanation settings: incomplete answer (${problem})`);
  return body as AiExplainSettings;
}

/** Calls POST /api/findings/{id}/explain. Never persists or caches the answer. */
export async function requestFindingExplanation(findingId: string, question: string): Promise<FindingExplanation> {
  const trimmed = question.trim();
  const payload = trimmed === "" ? {} : { question: trimmed };
  const body = await apiSend<unknown>("POST", explainPath(findingId), "explain this finding", payload);
  const problem = validateFindingExplanation(body);
  if (problem) throw new ApiError(502, `finding explanation: incomplete answer (${problem})`);
  return body as FindingExplanation;
}

// ── display helpers ────────────────────────────────────────────────────────

export interface ResolvedReference {
  id: string;
  kind: string;
  label: string;
}

export function referenceKindLabel(kind: string): string {
  switch (kind) {
    case "finding":
      return "finding";
    case "control":
      return "control";
    case "evidence":
      return "evidence";
    case "event":
      return "event";
    case "graph_neighbour":
      return "graph neighbour";
    default:
      return kind.trim() || "unknown reference";
  }
}

export function resolveStatementReferences(refs: readonly string[], references: readonly ExplainReference[]): ResolvedReference[] {
  const byId = new Map<string, ExplainReference>();
  for (const r of references) byId.set(r.id, r);
  return refs.map((id) => {
    const match = byId.get(id);
    if (!match) return { id, kind: "unknown reference", label: id };
    return {
      id: match.id,
      kind: referenceKindLabel(match.kind),
      label: match.label.trim() || match.id,
    };
  });
}

export function verdictStatusLabel(status: string): string {
  const s = status.trim().toLowerCase();
  switch (s) {
    case "open":
      return "Open";
    case "fixed":
      return "Fixed";
    case "not_assessed":
      return "Not assessed";
    case "excepted":
      return "Excepted";
    case "":
      return "Unknown";
    default:
      return status;
  }
}

export function verdictControlStatusLabel(status: string): string {
  const s = status.trim().toLowerCase();
  switch (s) {
    case "pass":
      return "Pass";
    case "fail":
      return "Fail";
    case "not_assessed":
      return "Not assessed";
    case "":
      return "Unknown";
    default:
      return status;
  }
}

export function verdictEvidenceStateLabel(state: string): string {
  const s = state.trim().toLowerCase();
  switch (s) {
    case "recorded":
      return "Recorded";
    case "missing":
      return "Missing";
    case "unverified":
      return "Unverified";
    case "not_assessed":
      return "Not assessed";
    case "":
      return "Unknown";
    default:
      return state;
  }
}

export function explainErrorText(e: unknown): string {
  const code = e instanceof ApiError ? `${e.code ?? ""} ${e.message}`.toLowerCase() : "";
  const status = e instanceof ApiError ? e.status : 0;
  if (code.includes("ai_not_configured") || status === 409) {
    return "AI explanations are turned off or no AI provider is configured for this deployment.";
  }
  if (code.includes("ai_explain_rate_limited") || status === 429) {
    return "Too many explanation requests were sent for your organisation. Wait a minute and try again.";
  }
  if (code.includes("ai_response_refused") || status === 422) {
    return "The AI answer did not pass the safety checks, so it was refused and is not shown.";
  }
  if (code.includes("audit_unavailable") || status === 503) {
    return "This request could not be completed because auditing is unavailable. Try again shortly.";
  }
  if (
    code.includes("provider_unavailable") ||
    code.includes("provider unavailable") ||
    code.includes("ai_provider_unavailable") ||
    code.includes("backend_unreachable") ||
    status === 502
  ) {
    return "The AI provider is unavailable right now, so no explanation was produced. Try again later.";
  }
  if (status === 504) {
    return "The explanation request timed out before finishing. Try again later.";
  }
  if (code.includes("invalid_question")) {
    return `Enter a question of at most ${AI_EXPLAIN_QUESTION_MAX} characters, or leave it blank.`;
  }
  if (status === 400) {
    return "The request was not accepted. Check your question and try again.";
  }
  if (status === 404) {
    return "This finding no longer exists.";
  }
  if (status === 401 || status === 403) {
    return "You do not have permission to explain this finding.";
  }
  return "No explanation could be loaded right now. Try again shortly.";
}

export function aiSettingsErrorText(e: unknown): string {
  const code = e instanceof ApiError ? `${e.code ?? ""} ${e.message}`.toLowerCase() : "";
  const status = e instanceof ApiError ? e.status : 0;
  if (code.includes("mfa_required")) {
    return "Changing AI explanation settings needs a sign-in with two-step verification. Set it up under Account security, then sign in again.";
  }
  if (code.includes("organisation_admin_only") || status === 401 || status === 403) {
    return "Only an administrator with two-step verification can change this.";
  }
  if (code.includes("audit_unavailable") || status === 503) {
    return "The change could not be saved because auditing is unavailable. Try again shortly.";
  }
  if (status === 400) {
    return "The change was not accepted. Reload and try again.";
  }
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}
