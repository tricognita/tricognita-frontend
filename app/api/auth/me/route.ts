import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { findByEmail } from "@/lib/users";
import { getProfileViaGo, identityFailureCategory, isIdentityServiceUnavailable } from "@/lib/identity-client";
import { requestIdFor } from "@/lib/bff-log";
import { decideLive, parseLiveProfile } from "@/lib/session-live";
import { clearedAuthCookieHeaders } from "@/lib/session-clear";
import { revokeJti } from "@/lib/token-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const jar = await cookies();
  const token = jar.get(sessionCookieName())?.value;
  const session = await verifySession(token);
  if (!session) {
    return Response.json({ authenticated: false }, { status: 401 });
  }

  // F1.4 (Option B): re-check against the SAME authoritative identity source
  // login used, so role/plan/modules never drift from what Postgres says
  // right now — never just echo the session payload back. The legacy file
  // store has no notion of Postgres-sourced users, so it must not be
  // consulted on this path.
  if (process.env.IDENTITY_SOURCE === "postgres") {
    let profile;
    try {
      profile = await getProfileViaGo(session.email);
    } catch (err) {
      // The identity service (Go/Postgres) could not answer. That is an outage, NOT "you are signed out":
      // answering 401 here made every page tell a signed-in user they lacked access (or sent them to /login).
      // One log line with a request id and a fixed failure category (never the upstream body, never the email), so
      // an intermittent 503 can be traced to a timeout, a network failure or a Go 5xx after the fact.
      const requestId = requestIdFor(req);
      console.error(JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        msg: "identity_unavailable",
        route: "/api/auth/me",
        request_id: requestId,
        category: identityFailureCategory(err),
        upstream_status: isIdentityServiceUnavailable(err) ? err.upstreamStatus : null,
      }));
      return Response.json(
        { error: "identity_unavailable", message: "The identity service is not reachable right now. Your session is not affected; try again shortly.", request_id: requestId },
        { status: 503, headers: { "Cache-Control": "no-store", "X-Request-ID": requestId } }
      );
    }
    // The edge does not look the profile up for this route (livenessDecidedByHandler): this one lookup serves both the
    // liveness decision and the answer. Same rule the edge applies elsewhere: an account that is gone or inactive, a
    // session older than the reset cut-off, or a role that drifted from the session's all end it here.
    const live = parseLiveProfile({ role: profile?.role, status: profile?.status, sessions_valid_after: profile?.sessionsValidAfter });
    // A missing account is "revoked" too (decideLive(null)): the edge used to end such a session here, so this
    // route must as well (revoke the jti, clear the cookies), not just answer 401 and leave the token usable.
    if (!profile || decideLive({ email: session.email, role: session.role, iat: session.iat }, live) === "revoked") {
      await revokeJti(session.jti, Math.max(session.exp - Math.floor(Date.now() / 1000), 60)).catch(() => {});
      return new Response(JSON.stringify({ authenticated: false, reason: "session_revoked" }), {
        status: 401,
        headers: clearedAuthCookieHeaders(),
      });
    }
    return Response.json({
      authenticated: true,
      email: profile.email,
      role: profile.role,
      exp: session.exp,
      plan: profile.plan,
      mfaEnabled: profile.mfaEnabled,
      mfaVerified: session.mfa === true,
      mfaEnrolRequired: profile.mfaEnrolRequired === true,
      modules: profile.modules,
      customRole: profile.customRole,
    });
  }

  const user = await findByEmail(session.email);
  if (!user) {
    return Response.json({ authenticated: false }, { status: 401 });
  }

  return Response.json({
    authenticated: true,
    email: session.email,
    role: session.role,
    exp: session.exp,
    plan: user.plan,
    mfaEnabled: user.mfaEnabled,
    mfaVerified: session.mfa === true,
    modules: user.modules,
  });
}
