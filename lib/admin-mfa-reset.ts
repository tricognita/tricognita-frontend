/**
 * lib/admin-mfa-reset.ts — policy for an administrator removing another user's
 * authenticator (lost-device recovery). Dependency-injected and free of
 * server-only imports so every branch is unit-testable; the route wires the
 * real store in (app/api/auth/admin-reset-mfa/route.ts).
 *
 * Policy, in order (each failure returns before anything is changed):
 *  1. no session                          -> 401
 *  2. role is not ADMIN                   -> 403 forbidden
 *  3. malformed body / missing userId     -> 400
 *  4. target unknown OR in another tenant -> 404 not_found (never reveals existence)
 *  5. target is the caller                -> 403 self_reset_forbidden. An admin removing
 *     their OWN second factor would turn a stolen session into a full takeover; the
 *     self-service path (a valid current code) is the only way to remove one's own MFA.
 *  6. `confirm` must equal the target's email (typed confirmation, enforced here and
 *     not only in the dialog)                       -> 400 confirmation_mismatch
 *  7. target has no authenticator         -> 409 mfa_not_enabled
 *  8. identity store unreachable          -> 503 identity_unavailable (fail closed, nothing reported as done)
 *  9. any other store error               -> surfaced as its code (409), never swallowed
 *
 * The authoritative audit record (`identity.mfa.admin_disable`, actor = admin) is
 * written by Go in the same transaction; the BFF adds `user.mfa_reset` to the
 * tenant trail only after Go confirmed.
 */
import type { Role } from "./auth";
import { canSeeTenant } from "./tenant-assign";

export interface ResetSession {
  email: string;
  role: Role | string;
  tenantId: string;
}

export interface ResetTarget {
  id: string;
  email: string;
  tenantId?: string;
  mfaEnabled: boolean;
}

export interface MfaResetDeps {
  findById(id: string): Promise<ResetTarget | null>;
  /** Removes the authenticator. Returns false when the user vanished. Throws on store failure. */
  disableMfa(target: ResetTarget, actorEmail: string): Promise<boolean>;
  isUnavailable(err: unknown): boolean;
  audit(session: ResetSession, type: string, metadata: Record<string, unknown>): Promise<unknown>;
}

export interface MfaResetResult {
  status: number;
  body: Record<string, unknown>;
}

const fail = (status: number, error: string, extra: Record<string, unknown> = {}): MfaResetResult => ({
  status,
  body: { error, ...extra },
});

export async function resetUserMfa(
  session: ResetSession | null,
  rawBody: unknown,
  deps: MfaResetDeps,
): Promise<MfaResetResult> {
  if (!session) return fail(401, "unauthenticated");
  if (session.role !== "ADMIN") return fail(403, "forbidden");

  const b = (rawBody && typeof rawBody === "object" ? rawBody : {}) as { userId?: unknown; confirm?: unknown };
  if (typeof b.userId !== "string" || !b.userId) return fail(400, "missing_user_id");

  let target: ResetTarget | null;
  try {
    target = await deps.findById(b.userId);
  } catch (err) {
    return storeError(err, deps);
  }
  if (!target || !canSeeTenant(session.tenantId, target.tenantId)) return fail(404, "not_found");

  if (target.email.toLowerCase() === session.email.toLowerCase()) {
    return fail(403, "self_reset_forbidden", {
      message: "You cannot remove your own authenticator here. Use Security settings with a current code.",
    });
  }
  if (typeof b.confirm !== "string" || b.confirm.trim().toLowerCase() !== target.email.toLowerCase()) {
    return fail(400, "confirmation_mismatch", { message: "Type the user's email address to confirm." });
  }
  if (!target.mfaEnabled) return fail(409, "mfa_not_enabled");

  let done: boolean;
  try {
    done = await deps.disableMfa(target, session.email);
  } catch (err) {
    return storeError(err, deps);
  }
  if (!done) return fail(404, "not_found");

  // The reset has committed in Go. Mirror it into the tenant trail; a failure here is
  // reported, not hidden, but does not undo (or deny) a completed reset.
  const audited = await deps
    .audit(session, "user.mfa_reset", { target: target.email, targetId: target.id })
    .then((r) => r !== false)
    .catch(() => false);
  return { status: 200, body: { ok: true, target: target.email, auditRecorded: audited } };
}

function storeError(err: unknown, deps: MfaResetDeps): MfaResetResult {
  if (deps.isUnavailable(err)) return fail(503, "identity_unavailable");
  const code = err instanceof Error && /^[a-z_]+$/.test(err.message) ? err.message : "mfa_reset_failed";
  return fail(code === "mfa_unavailable" ? 503 : 409, code);
}
