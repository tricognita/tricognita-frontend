import "server-only";
/**
 * lib/users-go.ts — the Postgres-backed identity store, reached through the Go API.
 *
 * Selected by IDENTITY_SOURCE=postgres (see lib/users.ts). The Go API owns the
 * users table: every change is one transaction there, the last-platform-admin
 * rule is enforced under row locks, and TOTP secrets are sealed in the database
 * and never come back to the BFF.
 *
 * Failure policy: there is no fallback. If the Go API or its database cannot be
 * reached or answers 5xx, these functions THROW IdentityUnavailableError and the
 * caller returns an error. Nothing is cached, held in memory or written to a
 * second store, and nothing is reported as saved that was not committed.
 */
import { GO_API } from "@/lib/jit-secret";
import type { Role } from "@/lib/auth";
import type { User, UserPlan, UserStatus } from "@/lib/users";

export class IdentityUnavailableError extends Error {
  /** Go's stable error code for a 5xx, when it sent one (e.g. "mfa_unavailable": no IDENTITY_MFA_KEYS). Never a body. */
  readonly goError?: string;
  constructor(detail: string, goError?: string) {
    super(`identity_unavailable: ${detail}`);
    this.name = "IdentityUnavailableError";
    if (goError && /^[a-z_]{1,40}$/.test(goError)) this.goError = goError;
  }
}

/** True when Go refused because the MFA encryption key is not configured (fail-closed; nothing was changed). */
export function isMfaKeyUnavailable(err: unknown): boolean {
  return isIdentityUnavailable(err) && (err as IdentityUnavailableError).goError === "mfa_unavailable";
}

/** Class identity can differ across bundles; the name is the contract. */
export function isIdentityUnavailable(err: unknown): boolean {
  return err instanceof Error && err.name === "IdentityUnavailableError";
}

interface GoUserRecord {
  id: string;
  email: string;
  name: string;
  role: Role;
  plan: UserPlan;
  status: UserStatus;
  /** Tenant SLUG (canonical, see handoffs/R-contract.md); the session, JIT claim and PLATFORM_TENANT all use it. */
  tenant_id: string;
  /** tenants.id UUID, informational only. */
  tenant_uuid?: string;
  must_reset: boolean;
  modules: string[] | null;
  mfa_enabled: boolean;
  last_login_at: string | null;
  created_at: string;
}

const TIMEOUT_MS = 30_000;

/**
 * F1: the Go identity API binds every call to a tenant. Session-bound calls carry the signed JIT token of the
 * caller's own session (tenant and role from the verified cookie, never from request input); the Go API refuses
 * anything outside that tenant unless the session is a platform ADMIN. The service key alone authorizes nothing.
 * Pre-session calls (login bookkeeping, forced password change) say so with `authn` and send no token; Go accepts
 * that class only for the single-account operations it defines.
 */
async function actingHeaders(authn: boolean): Promise<Record<string, string>> {
  if (authn) return { "X-Identity-Purpose": "authn" };
  const { cookies } = await import("next/headers");
  const { verifySession, sessionCookieName } = await import("@/lib/auth");
  const { getJitToken } = await import("@/lib/jit-token");
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) throw new IdentityUnavailableError("no session to act for");
  const token = await getJitToken({ sub: session.email, tenantId: session.tenantId, role: session.role, acting: true });
  return { "X-Acting-Token": token, "X-Acting-Tenant": session.tenantId };
}

/** Result of a call: HTTP status and parsed JSON body (null if none). 5xx and transport errors throw. */
async function call(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  opts: { authn?: boolean; anonymous?: boolean } = {},
): Promise<{ status: number; data: Record<string, unknown> | null }> {
  const key = process.env.INTERNAL_SERVICE_KEY;
  if (!key) throw new IdentityUnavailableError("INTERNAL_SERVICE_KEY not configured");
  // anonymous: the one-time setup token is the credential (completeSetupPassword); Go reads no acting token there.
  const acting = opts.anonymous === true ? {} : await actingHeaders(opts.authn === true);
  let res: Response;
  try {
    res = await fetch(`${GO_API}/api/internal/identity/${path}`, {
      method,
      headers: {
        Authorization: `Internal ${key}`,
        ...acting,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new IdentityUnavailableError(err instanceof Error ? err.message : "request failed");
  }
  if (res.status >= 500) {
    // Still an outage for every caller (fail closed); Go's error code is kept so the MFA route can say *why*.
    let goError: string | undefined;
    try { const b = (await res.json()) as { error?: unknown }; if (typeof b.error === "string") goError = b.error; } catch { /* no body */ }
    throw new IdentityUnavailableError(`upstream ${res.status}`, goError);
  }
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

function errCode(data: Record<string, unknown> | null): string {
  return typeof data?.error === "string" ? data.error : "unknown_error";
}

/** The Go record has no password material; the User type's secret fields are therefore always null here. */
function toUser(r: GoUserRecord): User {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    role: r.role,
    plan: r.plan,
    tenantId: r.tenant_id,
    status: r.status,
    salt: null,
    passwordHash: null,
    mfaSecret: null,
    mfaEnabled: r.mfa_enabled,
    lastLoginAt: r.last_login_at,
    createdAt: r.created_at,
    mustReset: r.must_reset,
    modules: r.modules ?? undefined,
  };
}

function expectUser(status: number, data: Record<string, unknown> | null, ok: number[] = [200]): User | null {
  if (status === 404) return null;
  if (!ok.includes(status)) throw new Error(errCode(data));
  return toUser(data as unknown as GoUserRecord);
}

export async function listUsers(): Promise<User[]> {
  const { status, data } = await call("GET", "users");
  if (status === 403) throw new Error(errCode(data));
  if (status !== 200) throw new IdentityUnavailableError(`list ${status}`);
  return ((data?.users ?? []) as GoUserRecord[]).map(toUser);
}

export async function findByEmail(email: string): Promise<User | null> {
  const { status, data } = await call("GET", `user?email=${encodeURIComponent(email)}`);
  return expectUser(status, data);
}

export async function findById(id: string): Promise<User | null> {
  const { status, data } = await call("GET", `user?id=${encodeURIComponent(id)}`);
  return expectUser(status, data);
}

export async function touchLogin(email: string): Promise<void> {
  const { status } = await call("POST", "user/login", { email }, { authn: true });
  if (status !== 200 && status !== 404) throw new IdentityUnavailableError(`login record ${status}`);
}

export async function inviteUser(input: {
  email: string;
  name: string;
  role: Role;
  plan?: UserPlan;
  modules?: string[];
  tenantId?: string;
  actor?: string;
}): Promise<User> {
  const { status, data } = await call("POST", "users", {
    email: input.email,
    name: input.name,
    role: input.role,
    plan: input.plan ?? "free",
    modules: input.modules,
    tenant: input.tenantId ?? "tricognita-global",
    actor: input.actor,
  });
  const u = expectUser(status, data, [201]);
  if (!u) throw new Error("not_found");
  return u;
}

async function update(id: string, patch: Record<string, unknown>): Promise<User | null> {
  const { status, data } = await call("POST", "user/update", { id, ...patch });
  return expectUser(status, data);
}

export const updateRole = (id: string, role: Role) => update(id, { role });
export const updatePlan = (id: string, plan: UserPlan) => update(id, { plan });
export const updateModules = (id: string, modules: string[]) => update(id, { modules });
export const setStatus = (id: string, status: UserStatus) => update(id, { status });

/** Self-service account removal is a deactivation: the runtime role cannot DELETE users, and the audit trail keeps its subject. */
export async function deleteUser(id: string, actor?: string): Promise<boolean> {
  return (await update(id, { status: "deactivated", ...(actor ? { actor } : {}) })) !== null;
}

export async function adminResetPassword(id: string, tempPassword: string): Promise<User | null> {
  const { status, data } = await call("POST", "user/password", { mode: "admin_reset", id, temp: tempPassword });
  return expectUser(status, data);
}

export async function changePassword(
  email: string,
  currentPw: string,
  nextPw: string,
): Promise<"ok" | "wrong_password" | "not_found" | "sso_required"> {
  const { status, data } = await call("POST", "user/password", { mode: "change", email, current: currentPw, next: nextPw });
  if (status === 200) return "ok";
  if (status === 401) return "wrong_password";
  if (status === 404) return "not_found";
  if (status === 409 && errCode(data) === "sso_required") return "sso_required";
  throw new IdentityUnavailableError(`password change ${status}`);
}

/** The forced change after a bootstrap or admin reset. The server refuses it unless must_reset is set. */
export async function resetUserPassword(email: string, nextPw: string): Promise<boolean> {
  const { status } = await call("POST", "user/password", { mode: "complete_reset", email, next: nextPw });
  if (status === 200) return true;
  if (status === 404 || status === 409) return false;
  throw new IdentityUnavailableError(`password reset ${status}`);
}

export async function registerUser(): Promise<User> {
  throw new Error("registration_unavailable");
}

// ── MFA (secrets stay in Go) ─────────────────────────────────────────────────

export async function mfaBegin(email: string): Promise<{ secret: string; uri: string }> {
  const { status, data } = await call("POST", "user/mfa", { action: "begin", email });
  if (status === 404) throw new Error("user_not_found");
  if (status !== 200) throw new Error(errCode(data));
  return { secret: String(data?.secret), uri: String(data?.uri) };
}

export async function mfaConfirm(email: string, code: string): Promise<"ok" | "invalid_code"> {
  const { status, data } = await call("POST", "user/mfa", { action: "confirm", email, code });
  if (status === 200) return "ok";
  if (status === 400 && errCode(data) === "invalid_code") return "invalid_code";
  throw new Error(errCode(data));
}

export async function mfaDisable(email: string, code: string): Promise<"ok" | "invalid_code"> {
  const { status, data } = await call("POST", "user/mfa", { action: "disable", email, code });
  if (status === 200) return "ok";
  if (status === 400 && errCode(data) === "invalid_code") return "invalid_code";
  throw new Error(errCode(data));
}

/** Ten new single-use recovery codes, shown once. Needs a current authenticator code; replaces and voids the old set. */
export async function mfaRecoveryGenerate(email: string, code: string): Promise<{ codes: string[] } | "invalid_code"> {
  const { status, data } = await call("POST", "user/mfa", { action: "recovery_generate", email, code });
  if (status === 200 && Array.isArray(data?.codes)) return { codes: (data.codes as unknown[]).map(String) };
  if (status === 400 && errCode(data) === "invalid_code") return "invalid_code";
  throw new Error(errCode(data));
}

export async function mfaRecoveryStatus(email: string): Promise<number> {
  const { status, data } = await call("POST", "user/mfa", { action: "recovery_status", email });
  if (status === 200) return Number(data?.remaining ?? 0);
  throw new Error(errCode(data));
}

export async function mfaAdminDisable(id: string, actor: string): Promise<boolean> {
  const { status, data } = await call("POST", "user/mfa", { action: "admin_disable", id, actor });
  if (status === 200) return true;
  if (status === 404) return false;
  // 5xx/transport already threw IdentityUnavailableError in call(); a 4xx is a refusal to surface.
  throw new Error(errCode(data));
}

/** Platform ADMIN only (Go refuses anyone else). Returns the raw one-time token ONCE; it is never stored here. */
export async function mintSetupToken(target: { id?: string; email?: string }): Promise<
  | { kind: "ok"; token: string; expiresAt: string; email: string; name: string; userId: string }
  | { kind: "not_found" }
  | { kind: "forbidden" }
  | { kind: "not_awaiting_setup" }
> {
  const { status, data } = await call("POST", "user/setup-token", target);
  if (status === 200 && typeof data?.token === "string") {
    return { kind: "ok", token: data.token, expiresAt: String(data.expires_at ?? ""), email: String(data.email ?? ""), name: String(data.name ?? ""), userId: String(data.user_id ?? "") };
  }
  if (status === 404) return { kind: "not_found" };
  if (status === 403 || status === 401) return { kind: "forbidden" };
  if (status === 409) return { kind: "not_awaiting_setup" };
  throw new IdentityUnavailableError(`setup token ${status}`);
}

/** No session: the one-time token is the credential. One generic refusal for every bad-token reason. */
export async function completeSetupPassword(token: string, password: string): Promise<"ok" | "invalid_token" | "weak_password"> {
  const { status, data } = await call("POST", "setup-password", { token, password }, { anonymous: true });
  if (status === 200) return "ok";
  if (status === 400 && errCode(data) === "weak_password") return "weak_password";
  if (status === 400) return "invalid_token";
  throw new IdentityUnavailableError(`setup password ${status}`);
}
