import { ApiError, apiGet, apiSend } from "./client";

/**
 * API key rotation and the organisation's max key lifetime policy (API/api_key_rotation.go).
 *
 * Every field name matches the Go JSON response verbatim:
 *   GET/PUT /api/api-keys/policy      -> { version, max_expiry_days, updated_at }
 *   POST    /api/api-keys/{id}/rotate -> { id, key, key_prefix, name, scopes, expiry_days,
 *                                          expires_at, policy_capped, rotated_from,
 *                                          old_expires_at, grace_hours }
 */

export const API_KEY_POLICY_PATH = "/api/api-keys/policy";
export const API_KEY_POLICY_MIN_DAYS = 30;
export const API_KEY_POLICY_MAX_DAYS = 365;
export const API_KEY_MAX_GRACE_HOURS = 168;

export const API_KEY_GRACE_HOURS = [0, 24, 72, 168] as const;
export type ApiKeyGraceHours = (typeof API_KEY_GRACE_HOURS)[number];

export const API_KEY_GRACE_OPTIONS: ReadonlyArray<{ hours: ApiKeyGraceHours; label: string }> = [
  { hours: 0, label: "Stop right away (0 hours)" },
  { hours: 24, label: "24 hours" },
  { hours: 72, label: "72 hours" },
  { hours: 168, label: "7 days (168 hours)" },
];

export const API_KEY_EXPIRY_PRESETS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
  { days: 0, label: "Never expires" },
];

export const ISSUED_API_KEY_RE = /^tck_[0-9a-f]{64}$/;
export const API_KEY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ApiKeyPolicy {
  /** 0: no policy has been saved yet. */
  version: number;
  /** null: no organisation limit (beyond the 365-day hard maximum when an expiry is set). */
  max_expiry_days: number | null;
  updated_at: string | null;
}

export interface ApiKeyRotationResult {
  id: string;
  key: string;
  key_prefix: string;
  name: string;
  scopes: string[];
  expiry_days: number;
  expires_at: string | null;
  policy_capped: boolean;
  rotated_from: string;
  old_expires_at: string;
  grace_hours: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isPolicyDays = (v: unknown): v is number | null =>
  v === null || (typeof v === "number" && Number.isInteger(v) && v >= API_KEY_POLICY_MIN_DAYS && v <= API_KEY_POLICY_MAX_DAYS);
const isGraceHours = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= API_KEY_MAX_GRACE_HOURS;

export function validateApiKeyPolicy(b: unknown): string | null {
  if (!isObj(b) || !isVersion(b.version) || !("max_expiry_days" in b) || !isPolicyDays(b.max_expiry_days)) {
    return "malformed API key policy";
  }
  if (!("updated_at" in b) || (b.updated_at !== null && typeof b.updated_at !== "string")) {
    return "malformed API key policy";
  }
  return null;
}

export function validateApiKeyRotation(b: unknown): string | null {
  const bad = "the rotated key was not returned in the expected form";
  if (!isObj(b)) return bad;
  if (typeof b.id !== "string" || b.id === "") return bad;
  if (typeof b.key !== "string" || !ISSUED_API_KEY_RE.test(b.key)) return bad;
  if (typeof b.key_prefix !== "string" || b.key_prefix === "") return bad;
  if (typeof b.name !== "string") return bad;
  if (!Array.isArray(b.scopes) || !b.scopes.every((s) => typeof s === "string")) return bad;
  if (typeof b.expiry_days !== "number" || !Number.isInteger(b.expiry_days) || b.expiry_days < 0) return bad;
  if (b.expires_at !== null && typeof b.expires_at !== "string") return bad;
  if (typeof b.policy_capped !== "boolean") return bad;
  if (typeof b.rotated_from !== "string" || b.rotated_from === "") return bad;
  if (typeof b.old_expires_at !== "string" || b.old_expires_at === "") return bad;
  if (!isGraceHours(b.grace_hours)) return bad;
  return null;
}

export type PolicyPlan = { ok: true; body: string } | { ok: false; status: number; message: string };
export type RotatePlan = { ok: true; path: string; body: string } | { ok: false; status: number; message: string };

/** Only the fields Go accepts: { version, max_expiry_days }. */
export function planApiKeyPolicyUpdate(input: unknown): PolicyPlan {
  if (!isObj(input) || !isVersion(input.version) || !("max_expiry_days" in input) || !isPolicyDays(input.max_expiry_days)) {
    return {
      ok: false,
      status: 400,
      message: `Send {version, max_expiry_days}, with null or whole days from ${API_KEY_POLICY_MIN_DAYS} to ${API_KEY_POLICY_MAX_DAYS}.`,
    };
  }
  return { ok: true, body: JSON.stringify({ version: input.version, max_expiry_days: input.max_expiry_days }) };
}

/** Validates the key UUID and allow-lists { grace_hours } (0..168). */
export function planApiKeyRotate(id: string, input: unknown): RotatePlan {
  if (!API_KEY_UUID_RE.test(id)) {
    return { ok: false, status: 404, message: "key not found" };
  }
  if (!isObj(input) || !isGraceHours(input.grace_hours)) {
    return {
      ok: false,
      status: 400,
      message: `grace_hours must be between 0 and ${API_KEY_MAX_GRACE_HOURS}`,
    };
  }
  return {
    ok: true,
    path: `/api/api-keys/${id.toLowerCase()}/rotate`,
    body: JSON.stringify({ grace_hours: input.grace_hours }),
  };
}

function parsePolicy(body: unknown): ApiKeyPolicy {
  const problem = validateApiKeyPolicy(body);
  if (problem) throw new ApiError(502, `API key policy: incomplete answer (${problem})`);
  return body as ApiKeyPolicy;
}

function parseRotation(body: unknown): ApiKeyRotationResult {
  const problem = validateApiKeyRotation(body);
  if (problem) throw new ApiError(502, `rotate API key: incomplete answer (${problem})`);
  return body as ApiKeyRotationResult;
}

export const fetchApiKeyPolicy = async (): Promise<ApiKeyPolicy> =>
  parsePolicy(await apiGet<unknown>(API_KEY_POLICY_PATH, "the API key lifetime limit"));

export const saveApiKeyPolicy = async (version: number, maxExpiryDays: number | null): Promise<ApiKeyPolicy> =>
  parsePolicy(
    await apiSend<unknown>("PUT", API_KEY_POLICY_PATH, "update the API key lifetime limit", {
      version,
      max_expiry_days: maxExpiryDays,
    }),
  );

export const rotateApiKey = async (id: string, graceHours: ApiKeyGraceHours): Promise<ApiKeyRotationResult> =>
  parseRotation(
    await apiSend<unknown>("POST", `/api/api-keys/${encodeURIComponent(id)}/rotate`, "rotate this API key", {
      grace_hours: graceHours,
    }),
  );

// ── Form and display helpers ───────────────────────────────────────────────

/** Parses the policy form input: empty means no limit (null); otherwise whole days 30..365. */
export function parsePolicyDraft(
  raw: string,
): { ok: true; maxExpiryDays: number | null } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, maxExpiryDays: null };
  if (!/^\d{1,3}$/.test(trimmed)) {
    return {
      ok: false,
      message: `Enter whole days from ${API_KEY_POLICY_MIN_DAYS} to ${API_KEY_POLICY_MAX_DAYS}, or leave empty for no limit.`,
    };
  }
  const days = Number(trimmed);
  if (days < API_KEY_POLICY_MIN_DAYS || days > API_KEY_POLICY_MAX_DAYS) {
    return {
      ok: false,
      message: `Enter whole days from ${API_KEY_POLICY_MIN_DAYS} to ${API_KEY_POLICY_MAX_DAYS}, or leave empty for no limit.`,
    };
  }
  return { ok: true, maxExpiryDays: days };
}

/** Expiry choices permitted by the organisation policy. Never includes 0 ("Never expires") when a limit is set. */
export function allowedExpiryOptions(maxExpiryDays: number | null): Array<{ days: number; label: string }> {
  if (maxExpiryDays === null) {
    return API_KEY_EXPIRY_PRESETS.map((p) => ({ days: p.days, label: p.label }));
  }
  const opts = API_KEY_EXPIRY_PRESETS.filter((p) => p.days > 0 && p.days <= maxExpiryDays).map((p) => ({
    days: p.days,
    label: p.label,
  }));
  if (!opts.some((o) => o.days === maxExpiryDays)) {
    opts.push({ days: maxExpiryDays, label: `${maxExpiryDays} days (organisation limit)` });
    opts.sort((a, b) => a.days - b.days);
  }
  return opts;
}

export function defaultExpiryDays(maxExpiryDays: number | null): number {
  const opts = allowedExpiryOptions(maxExpiryDays);
  if (opts.some((o) => o.days === 90)) return 90;
  const positive = opts.filter((o) => o.days > 0);
  return positive.length ? positive[positive.length - 1].days : opts[0].days;
}

export function apiKeyPolicyErrorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined;
  if (code === "version_conflict") {
    return "Someone else changed the key lifetime limit while you were editing. Reload to see their change, then try again.";
  }
  if (code === "mfa_required") {
    return "Changing the key lifetime limit needs a sign-in with two-step verification. Set it up under Account security, then sign in again.";
  }
  if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
    return "Only an administrator can change the key lifetime limit.";
  }
  if (e instanceof ApiError && e.status === 400) {
    return `Enter whole days from ${API_KEY_POLICY_MIN_DAYS} to ${API_KEY_POLICY_MAX_DAYS}, or leave empty for no limit.`;
  }
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}

export function apiKeyRotateErrorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined;
  const msg = e instanceof ApiError ? e.message : "";
  if (code === "mfa_required") {
    return "Rotating a key needs a sign-in with two-step verification. Set it up under Account security, then sign in again.";
  }
  if (code === "organisation_admin_only" || (e instanceof ApiError && (e.status === 401 || e.status === 403))) {
    return "Only an administrator can rotate API keys.";
  }
  if (code === "api_key_already_rotated") return "This key has already been rotated.";
  if (code === "api_key_revoked") return "This key was revoked and cannot be rotated.";
  if (code === "api_key_expired") return "This key has already expired and cannot be rotated. Create a new key instead.";
  if (e instanceof ApiError && e.status === 409 && msg.includes("limit reached")) {
    return "You have reached the active API key limit. Revoke a key before rotating.";
  }
  if (e instanceof ApiError && e.status === 404) {
    return "This key was not found. Reload the page to see the current list.";
  }
  if (e instanceof ApiError && e.status === 400) {
    return "Choose how long the old key stays valid (0, 24, 72 or 168 hours).";
  }
  return "We could not confirm whether the key was rotated. Reload the list before trying again.";
}

export function apiKeyCreateErrorText(e: unknown, keyName: string): string {
  const code = e instanceof ApiError ? e.code : undefined;
  if (code === "expiry_exceeds_policy") {
    return "That expiry period is longer than your organisation's limit. Reload the page and choose an allowed period.";
  }
  const msg = e instanceof Error ? e.message : String(e);
  // AUD-9: after every retry the outcome can still be unknown. Say so and tell the admin what to do.
  const unknown = e instanceof ApiError && (e.status === 0 || e.status === 409 || e.status >= 500);
  if (unknown) {
    return `${msg}. The key may still have been created. If "${keyName}" appears in the list, revoke it: its value was never shown.`;
  }
  return msg;
}

/** Builds the MCP endpoint URL and client example config with a placeholder key (never a real secret). */
export function mcpClientConfig(apiBaseUrl: string | null): {
  endpoint: string | null;
  exampleUrl: string;
  configJson: string;
} {
  const endpoint = apiBaseUrl ? `${apiBaseUrl}/api/v1/mcp` : null;
  const exampleUrl = endpoint ?? "https://api.example.com/api/v1/mcp";
  const configJson = JSON.stringify(
    {
      mcpServers: {
        tricognita: {
          url: exampleUrl,
          headers: {
            Authorization: "Bearer YOUR_API_KEY",
          },
        },
      },
    },
    null,
    2,
  );
  return { endpoint, exampleUrl, configJson };
}
