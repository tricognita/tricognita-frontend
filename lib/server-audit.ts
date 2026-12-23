import "server-only";
import { persistClientAuditEvent, type UpstreamSession } from "@/lib/bff-upstream";
import { secretOrError } from "@/lib/jit-secret";
import { getJitToken } from "@/lib/jit-token";
import { GO_API } from "@/lib/jit-secret";
import { auditUnavailableResponse, requireAuditEvent } from "@/lib/audit-gate";

/**
 * The audit call speaks for the session. A caller that passes only email, tenant and role leaves sat, jti and mfa
 * undefined: getJitToken then takes all three from the verified session cookie. Never turn an absent mfa into false,
 * or the Go API refuses the record of every ADMIN and SECOPS action (mfa_required).
 */
function auditTokenOptions(session: UpstreamSession) {
  return { sub: session.email, tenantId: session.tenantId, role: session.role, sat: session.sat, jti: session.jti, mfa: session.mfa };
}

/**
 * Records an action that happens in the BFF (sign-in, sign-out, password change)
 * in the organisation's audit trail, through the Go API. The actor and tenant are
 * the verified session's, never request input.
 *
 * Best effort by design: a failure is logged and reported to the caller as false,
 * but never turns a completed sign-in into an error. It is not silent: the log line
 * names the event, and the trail simply lacks the entry.
 */
export async function recordServerAuditEvent(
  session: UpstreamSession,
  type: string,
  metadata: Record<string, unknown> = {},
  requestId = "",
): Promise<boolean> {
  try {
    if (secretOrError() instanceof Response) {
      console.error(`[server-audit] ${type}: JIT secret not configured; event not recorded`);
      return false;
    }
    const token = await getJitToken(auditTokenOptions(session));
    const result = await persistClientAuditEvent(
      { type, resource: "session", metadata },
      token,
      requestId || `srv-${Date.now().toString(36)}`,
    );
    if (!result.ok) console.error(`[server-audit] ${type}: not persisted (${result.reason})`);
    return result.ok;
  } catch (err) {
    console.error(`[server-audit] ${type}: ${err instanceof Error ? err.message : "failed"}`);
    return false;
  }
}

/**
 * Fail-closed counterpart for PRIVILEGED actions (sign-in, password change/reset, user and role administration).
 * Call it BEFORE the change. Returns null when the Go API confirmed the record (202); otherwise returns the 503
 * Response the route must return without performing the change. Use recordServerAuditEvent only for protective
 * and ordinary events (for example sign-out, which reduces authority).
 */
export async function requireServerAuditEvent(
  session: UpstreamSession,
  type: string,
  metadata: Record<string, unknown> = {},
  requestId = "",
): Promise<Response | null> {
  const rid = requestId || `srv-${Date.now().toString(36)}`;
  return (await auditRefusal(session, type, metadata, rid)) === null ? null : auditUnavailableResponse(rid);
}

/** null when Go confirmed the record, otherwise why not (logged). */
async function auditRefusal(session: UpstreamSession, type: string, metadata: Record<string, unknown>, rid: string): Promise<string | null> {
  let reason: string;
  try {
    if (secretOrError() instanceof Response) {
      reason = "JIT secret not configured";
    } else {
      const token = await getJitToken(auditTokenOptions(session));
      const result = await requireAuditEvent({ type, resource: "session", metadata }, token, rid, {
        fetch: (url, init) => fetch(url, init),
        goApi: GO_API,
      });
      if (result.ok) return null;
      reason = result.reason;
    }
  } catch (err) {
    reason = err instanceof Error ? err.message : "failed";
  }
  console.error(`[server-audit] ${type}: not persisted (${reason})`);
  return reason;
}

/**
 * Audit step for a person's own sign-in or password change. Fail closed like requireServerAuditEvent, with one
 * exception: under Go-owned identity a session without a second factor may be one the Go API refuses with
 * mfa_required (enrolment pending, privileged role, or the organisation requires MFA). Refusing the sign-in or the
 * mandatory password change for that would lock the person out of enrolling. Go has then already saved, or saves in
 * the same transaction, its own record (auth.password.verified, identity.password.*), so this mirror is best-effort.
 */
export async function auditOwnCredentialEvent(
  session: UpstreamSession,
  type: string,
  metadata: Record<string, unknown> = {},
  requestId = "",
): Promise<Response | null> {
  if (process.env.IDENTITY_SOURCE === "postgres" && session.mfa !== true) {
    await recordServerAuditEvent(session, type, metadata, requestId);
    return null;
  }
  const rid = requestId || `srv-${Date.now().toString(36)}`;
  const reason = await auditRefusal(session, type, metadata, rid);
  if (reason === null) return null;
  // Legacy identity, organisation mandates MFA, not enrolled yet: Go refuses this session everywhere, so all it can do
  // is enrol. Only this exact answer passes; an outage or any other refusal still stops the sign-in.
  if (reason === "mfa_required" && session.mfa !== true) return null;
  return auditUnavailableResponse(rid);
}

/**
 * Audit step for a user-administration change (role, plan, modules, status). Privileged parts are required BEFORE
 * the change (a non-null return is the 503 the route must return, with nothing changed); authority-reducing parts
 * (demotion, deactivation) are recorded best-effort and never block.
 */
export async function auditUserChange(
  session: UpstreamSession,
  audits: Array<{ type: string; privileged: boolean; metadata: Record<string, unknown> }>,
): Promise<Response | null> {
  for (const a of audits.filter((x) => x.privileged)) {
    const refused = await requireServerAuditEvent(session, a.type, a.metadata);
    if (refused) return refused;
  }
  for (const a of audits.filter((x) => !x.privileged)) {
    await recordServerAuditEvent(session, a.type, a.metadata);
  }
  return null;
}
