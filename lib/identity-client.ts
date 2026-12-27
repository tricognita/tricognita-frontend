import "server-only";
import { GO_API } from "@/lib/jit-secret";
import type { Role } from "@/lib/auth";

/**
 * The Go identity service could not give an answer (5xx, 429, network error, timeout). Never a sign-in, never a
 * sign-out: callers answer 503 + Retry-After. `upstreamStatus` is for server-side logs only (0 = no HTTP answer).
 */
export class IdentityServiceUnavailableError extends Error {
  constructor(readonly upstreamStatus: number, detail = "") {
    super(`identity_service_unavailable: ${upstreamStatus || detail || "no response"}`);
    this.name = "IdentityServiceUnavailableError";
  }
}

export function isIdentityServiceUnavailable(err: unknown): err is IdentityServiceUnavailableError {
  return err instanceof Error && err.name === "IdentityServiceUnavailableError";
}

/**
 * Why an identity call failed, as a short fixed label for server-side logs (never shown to users, never containing
 * the upstream body). Lets an operator tell a timeout from a network failure from a Go 5xx after the fact:
 *   "timeout"              no answer within the deadline (AbortSignal.timeout)
 *   "network"              no HTTP answer for another reason (DNS, TLS, connection reset, refused)
 *   "upstream_<status>"    Go answered 5xx or 429
 *   "internal"             anything else (e.g. missing configuration, an unexpected 4xx, a parse error)
 */
export function identityFailureCategory(err: unknown): string {
  if (isIdentityServiceUnavailable(err)) {
    if (err.upstreamStatus > 0) return `upstream_${err.upstreamStatus}`;
    return /TimeoutError|AbortError/.test(err.message) ? "timeout" : "network";
  }
  return "internal";
}

/** fetch() for the identity service: a transport failure or timeout is "unavailable", not an internal error. */
async function identityFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    throw new IdentityServiceUnavailableError(0, err instanceof Error ? err.name : "fetch_failed");
  }
}

/** 5xx and 429 mean the service is down or shedding load: retryable unavailability. */
function isUnavailableStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

/**
 * lib/identity-client.ts — Milestone F / F1.4 (Option B).
 *
 * Verifies credentials against the Go Identity API instead of the legacy BFF
 * store. Go owns credentials + Postgres; the BFF still issues the edge session
 * (this only replaces the verification step). Selected per-request by
 * IDENTITY_SOURCE=postgres in the login route; default keeps the legacy store,
 * so production is unchanged until the migration validation gate passes.
 */

// The subset of the legacy User shape the login flow needs. Field names match
// so callers can use `User | GoIdentity` interchangeably.
export interface GoIdentity {
  email: string;
  role: Role;
  tenantId: string;
  name: string;
  mustReset: boolean;
  mfaEnabled: boolean;
  /** True when the second factor was checked (by Go) on this very call. */
  mfaVerified: boolean;
  /** A reset left a new authenticator to enrol; the session is confined to enrolment (lib/mfa-enrol.ts). */
  mfaEnrolRequired: boolean;
  /** Unix seconds of the last MFA reset (0 = none); new sessions are issued no earlier than this. */
  sessionsValidAfter: number;
}

export type GoVerifyResult =
  | { kind: "ok"; identity: GoIdentity }
  | { kind: "mfa_required" }
  | { kind: "invalid_credentials" }
  | { kind: "invalid_mfa_code" }
  | { kind: "recovery_locked" }
  /** The password is right, but the organisation only allows single sign-on. */
  | { kind: "sso_required" }
  /** The password is right, but the organisation is suspended. */
  | { kind: "tenant_suspended" };

/**
 * verifyViaGo — POST to the Go internal verify endpoint. Returns the identity on
 * success, null on invalid credentials, and THROWS on any other failure so the
 * caller returns 500 (never a false-positive login).
 */
export async function verifyViaGo(email: string, password: string, mfaCode?: string, recoveryCode?: string): Promise<GoVerifyResult> {
  const key = process.env.INTERNAL_SERVICE_KEY;
  if (!key) throw new Error("INTERNAL_SERVICE_KEY not configured");

  const res = await identityFetch(`${GO_API}/api/internal/auth/verify`, {
    method: "POST",
    headers: { Authorization: `Internal ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, ...(mfaCode ? { mfa_code: mfaCode } : recoveryCode ? { recovery_code: recoveryCode } : {}) }),
    // 30s, not a security relaxation: the audit-chain writes this endpoint's
    // own success path makes (see audit.Record) are several sequential DB
    // round trips, and against a remote validation database that can run to
    // a few seconds on its own — this just keeps a slow-but-legitimate
    // verification from being aborted before Go ever answers.
    signal: AbortSignal.timeout(30_000),
  });

  if (res.status === 401) {
    const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    // A wrong recovery code looks exactly like a wrong authenticator code to the caller.
    return d.error === "invalid_mfa_code" || d.error === "invalid_recovery_code" ? { kind: "invalid_mfa_code" } : { kind: "invalid_credentials" };
  }
  if (res.status === 429) {
    const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (d.error === "recovery_locked") return { kind: "recovery_locked" };
  }
  if (res.status === 403) {
    const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (d.error === "sso_required" || d.error === "tenant_suspended") return { kind: d.error };
  }
  // 5xx (including 503 mfa_unavailable) and 429: never a login, never a guess; retryable.
  if (isUnavailableStatus(res.status)) throw new IdentityServiceUnavailableError(res.status);
  if (!res.ok) throw new Error(`identity verify upstream ${res.status}`);

  const d = (await res.json()) as Record<string, unknown>;
  if (d.mfa_required === true) return { kind: "mfa_required" };
  return { kind: "ok", identity: identityFrom(d) };
}

/** The identity object of password sign-in and single sign-on. */
export function identityFrom(d: Record<string, unknown>): GoIdentity {
  return {
    email: String(d.email ?? ""),
    role: String(d.role ?? "") as Role,
    tenantId: String(d.tenant_id ?? ""),
    name: String(d.name ?? ""),
    mustReset: Boolean(d.must_reset),
    mfaEnabled: Boolean(d.mfa_enabled),
    mfaVerified: d.mfa_verified === true,
    mfaEnrolRequired: d.mfa_enrol_required === true,
    sessionsValidAfter: Number(d.sessions_valid_after) > 0 ? Number(d.sessions_valid_after) : 0,
  };
}

/**
 * One call to the Go single sign-on routes. The caller decides what each status means; a transport failure or
 * timeout THROWS IdentityServiceUnavailableError. The body sent holds codes and tokens: never log it.
 */
export async function ssoPost(step: "start" | "complete" | "mfa", body: Record<string, string>): Promise<{ status: number; data: Record<string, unknown> }> {
  const key = process.env.INTERNAL_SERVICE_KEY;
  if (!key) throw new Error("INTERNAL_SERVICE_KEY not configured");
  const res = await identityFetch(`${GO_API}/api/internal/sso/${step}`, {
    method: "POST",
    headers: { Authorization: `Internal ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, data: data && typeof data === "object" ? data : {} };
}

// The profile shape /api/auth/me needs — no password, no mfaSecret (the
// Go profile endpoint never returns one; see api/identity.go handleGetProfile).
export interface GoProfile {
  email: string;
  role: Role;
  tenantId: string;
  name: string;
  mustReset: boolean;
  mfaEnabled: boolean;
  plan: string;
  status: string;
  modules: string[] | null;
  /** As the API sent it; undefined when the person holds no custom role. */
  customRole?: unknown;
  /** See GoIdentity. */
  mfaEnrolRequired: boolean;
  /** Unix seconds; sessions and refresh tokens issued before it are void. 0 = no reset on record. */
  sessionsValidAfter: number;
}

/**
 * getProfileViaGo — GET the Go internal profile endpoint for an email whose
 * session was already verified at the edge (no password involved). Returns
 * the CURRENT Postgres profile, null if the account no longer exists or was
 * deactivated, and THROWS on any other failure. Used by /api/auth/me under
 * IDENTITY_SOURCE=postgres so role/tenant/plan never drift from the same
 * authoritative source login used — never trust the session payload alone
 * for these.
 */
export async function getProfileViaGo(email: string): Promise<GoProfile | null> {
  const key = process.env.INTERNAL_SERVICE_KEY;
  if (!key) throw new Error("INTERNAL_SERVICE_KEY not configured");

  const res = await identityFetch(
    `${GO_API}/api/internal/auth/profile?email=${encodeURIComponent(email)}`,
    {
      method: "GET",
      headers: { Authorization: `Internal ${key}` },
      // A single-row lookup, no audit-chain writes on this path — should be
      // fast, but the remote validation database can still add a few
      // seconds of round-trip, so give it real headroom rather than 10s.
      signal: AbortSignal.timeout(30_000),
    }
  );

  if (res.status === 404) return null;
  if (isUnavailableStatus(res.status)) throw new IdentityServiceUnavailableError(res.status);
  if (!res.ok) throw new Error(`identity profile upstream ${res.status}`);

  const d = (await res.json()) as Record<string, unknown>;
  return {
    email: String(d.email ?? ""),
    role: String(d.role ?? "") as Role,
    tenantId: String(d.tenant_id ?? ""),
    name: String(d.name ?? ""),
    mustReset: Boolean(d.must_reset),
    mfaEnabled: Boolean(d.mfa_enabled),
    plan: String(d.plan ?? ""),
    status: String(d.status ?? ""),
    modules: Array.isArray(d.modules) ? (d.modules as string[]) : null,
    ...(d.custom_role != null && { customRole: d.custom_role }),
    mfaEnrolRequired: d.mfa_enrol_required === true,
    sessionsValidAfter: Number(d.sessions_valid_after) > 0 ? Number(d.sessions_valid_after) : 0,
  };
}
