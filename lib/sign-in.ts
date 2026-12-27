/**
 * The one way a verified identity becomes a session. Password sign-in and single sign-on both end here, so the audit
 * record, the enrolment and forced-reset flags, the refresh-token registry and the cookies cannot drift apart.
 * Callers have already checked the password (or the identity provider) and the second factor.
 */
import { auditOwnCredentialEvent } from "@/lib/server-audit";
import { type Role, signSession, signRefreshToken, verifySession, sessionCookieName, sessionCookieOptions, refreshCookieName, refreshCookieOptions } from "@/lib/auth";
import { touchLogin } from "@/lib/users";
import { recordEvent } from "@/lib/datasets";
import { legacyRefreshCookieClear } from "@/lib/session-clear";
import { registerSession, storeRefreshToken, recordSecurityEvent, revocationFailClosed } from "@/lib/token-store";

export interface SignInUser {
  email: string;
  role: Role;
  tenantId: string;
  name: string;
  mustReset: boolean;
}

export async function establishSession(
  req: Request,
  rid: string,
  user: SignInUser,
  { mfaVerified, mfaEnrolRequired, sessionsValidAfter, ip }: { mfaVerified: boolean; mfaEnrolRequired: boolean; sessionsValidAfter: number; ip: string },
): Promise<Response> {
  // Bind access token to the client's User-Agent fingerprint
  const userAgent    = req.headers.get("user-agent") ?? "";
  // The session lineage's authentication time (Go contract §2): sat = max(now, sessions_valid_after), computed
  // once so both tokens carry the same value; every refresh copies it unchanged.
  const sat = Math.max(Math.floor(Date.now() / 1000), sessionsValidAfter);
  const accessToken  = await signSession(user.email, user.role, user.tenantId, userAgent, user.mustReset, mfaVerified, mfaEnrolRequired, sessionsValidAfter, Infinity, sat);

  // Organisation audit trail (hash-chained, tenant-scoped). The record is saved BEFORE any token leaves this process:
  // if it cannot be saved no session is issued (503). It is written with the new session's own sat and jti, because
  // no session cookie exists yet and the Go API refuses a user token without them.
  const signed = await verifySession(accessToken, "", false);
  const auditRefused = await auditOwnCredentialEvent(
    { email: user.email, tenantId: user.tenantId, role: user.role, sat: signed?.sat, jti: signed?.jti, mfa: mfaVerified },
    "auth.login",
    { mfa: mfaVerified, must_reset: user.mustReset, mfa_enrol_required: mfaEnrolRequired, ip },
    rid,
  );
  if (auditRefused) return auditRefused;
  await touchLogin(user.email);

  const refreshToken = await signRefreshToken(user.email, user.role, user.tenantId, mfaVerified, sessionsValidAfter, undefined, sat);

  // Persist refresh token in Redis for server-side rotation + revocation. Under the fail-closed policy
  // (production) a sign-in whose refresh token cannot be registered is refused, with no cookies: the session
  // could not be rotated or revoked server-side. Outside it (local development without Redis) sign-in proceeds
  // and refresh simply is not available.
  try {
    await storeRefreshToken(refreshToken, {
      email:     user.email,
      role:      user.role,
      tenantId:  user.tenantId,
      accessJti: "",
      createdAt: Math.floor(Date.now() / 1000),
      ip,
      ua:        userAgent.slice(0, 200),
    });
    await registerSession({ tenantId: user.tenantId, email: user.email, sat, ip, ua: userAgent, signedInAt: Math.floor(Date.now() / 1000) });
  } catch {
    if (revocationFailClosed()) {
      return new Response(
        JSON.stringify({ error: "session_store_unavailable", message: "Sign-in is temporarily unavailable. Try again shortly." }),
        { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "5", "X-Request-ID": rid } }
      );
    }
  }

  // Security telemetry
  recordSecurityEvent({
    type:  "login_success",
    email: user.email,
    tenantId: user.tenantId,
    ip, ua: userAgent,
    ts: new Date().toISOString(),
    data: { role: user.role },
  }).catch(() => {});

  // Fire-and-forget dataset event
  recordEvent(
    "user_login",
    { email: user.email, role: user.role },
    { success: true, ts: new Date().toISOString() },
    { source: "auth_login", user_email: user.email }
  ).catch(() => {});

  return new Response(
    JSON.stringify({ ok: true, email: user.email, role: user.role, name: user.name, ...(mfaEnrolRequired ? { mfa_enrol_required: true } : {}) }),
    {
      status: 200,
      headers: authCookieHeaders(rid, accessToken, refreshToken),
    }
  );
}

/** One Set-Cookie header per cookie (a comma-joined value is one cookie to a strict parser), plus the clearing of any
 *  refresh cookie left at the pre-/api/auth path by an older build. */
function authCookieHeaders(rid: string, accessToken: string, refreshToken: string): Headers {
  const h = new Headers({ "Content-Type": "application/json", "X-Request-ID": rid });
  h.append("Set-Cookie", `${sessionCookieName()}=${accessToken}; ${sessionCookieOptions()}`);
  h.append("Set-Cookie", `${refreshCookieName()}=${refreshToken}; ${refreshCookieOptions()}`);
  h.append("Set-Cookie", legacyRefreshCookieClear());
  return h;
}
