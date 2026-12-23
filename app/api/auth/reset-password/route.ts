import { cookies } from "next/headers";
import { verifySession, sessionCookieName, refreshCookieName, signSession, sessionCookieOptions } from "@/lib/auth";
import { resetUserPassword } from "@/lib/users";
import { auditOwnCredentialEvent } from "@/lib/server-audit";
import { revokeJti, deleteRefreshToken } from "@/lib/token-store";
import { clearedAuthCookieHeaders } from "@/lib/session-clear";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/reset-password
 * Mandatory rotation for bootstrap accounts.
 */
export async function POST(req: Request): Promise<Response> {
  const jar = await cookies();
  const sessionToken = jar.get(sessionCookieName())?.value;
  const session = await verifySession(sessionToken);

  if (!session) {
    return Response.json({ error: "unauthenticated" }, { status: 401 });
  }

  // Double check: is this user actually required to reset?
  if (!session.mustReset) {
    return Response.json(
      { error: "reset_not_required", message: "Password reset is not required for this session." },
      { status: 400 }
    );
  }

  let body: { password?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }

  const password = body.password ?? "";

  if (password.length < 12) {
    return Response.json(
      { error: "weak_password", message: "Production-grade passwords must be at least 12 characters." },
      { status: 400 }
    );
  }

  // Privileged: the audit record is saved BEFORE the password changes; without it nothing changes (503).
  const refused = await auditOwnCredentialEvent(session, "auth.password_changed", { reason: "mandatory_rotation" });
  if (refused) return refused;
  const success = await resetUserPassword(session.email, password);

  if (!success) {
    return Response.json({ error: "user_not_found" }, { status: 404 });
  }

  // With Go-owned identity the write voided every earlier session of the account, this one included
  // (re-issuing a cookie inside the same second would be voided too): end it and sign in again.
  if (process.env.IDENTITY_SOURCE === "postgres") {
    const rt = jar.get(refreshCookieName())?.value;
    if (rt) await deleteRefreshToken(rt).catch(() => {});
    await revokeJti(session.jti, Math.max(session.exp - Math.floor(Date.now() / 1000), 60)).catch(() => {});
    return new Response(JSON.stringify({ ok: true, reauth: true, message: "Password updated successfully." }), { status: 200, headers: clearedAuthCookieHeaders() });
  }

  // Re-issue session cookie with mustReset: false
  // Same session lineage: keep its authentication time (sat).
  const newToken = await signSession(session.email, session.role, session.tenantId, req.headers.get("user-agent") || "", false, session.mfa === true, false, 0, Infinity, session.sat);
  
  const res = Response.json({ ok: true, message: "Password updated successfully." });
  res.headers.append("Set-Cookie", `${sessionCookieName()}=${newToken}; ${sessionCookieOptions()}`);

  return res;
}

