import { cookies } from "next/headers";
import { verifySession, verifyRefreshToken, sessionCookieName, refreshCookieName } from "@/lib/auth";
import { recordServerAuditEvent } from "@/lib/server-audit";
import { findByEmail, deleteUser, sanitize } from "@/lib/users";
import { revokeJti, deleteRefreshToken } from "@/lib/token-store";
import { clearedAuthCookieValues } from "@/lib/session-clear";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Content-Type": "application/json", "Cache-Control": "no-store" };

// DELETE /api/auth/account — self-service account deletion.
//
// Under IDENTITY_SOURCE=postgres this is a deactivation through Go (`user/update status=deactivated`), which bumps
// sessions_valid_after (voiding every session lineage, so every JIT token Go sees for it is refused) and refuses the
// last platform admin. Success is reported ONLY when Go answered 200; an identity outage is 503, never ok:true
// (contract F6). This session's jti is then revoked and its refresh token deleted; if that shared-store write fails
// the account is still gone, and the response says revoked:false.
export async function DELETE(): Promise<Response> {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) {
    return Response.json({ error: "unauthenticated" }, { status: 401, headers: NO_STORE });
  }

  let user;
  try {
    user = await findByEmail(session.email);
  } catch {
    return Response.json({ error: "identity_unavailable" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
  }
  // The account must be the session's own and in the session's tenant: never act on a row the session cannot vouch for.
  if (!user || user.tenantId !== session.tenantId) {
    return Response.json({ error: "user_not_found" }, { status: 404, headers: NO_STORE });
  }

  // Deleting one's own account reduces authority: recorded best-effort, never blocked by an audit outage. Before the
  // write, because the deactivation voids this session and its token would then be refused.
  await recordServerAuditEvent(session, "auth.account_deleted");
  let deleted: boolean;
  try {
    deleted = await deleteUser(user.id, session.email);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "last_admin") {
      return Response.json(
        { error: "last_admin", message: "You are the last admin. Transfer admin rights before deleting your account." },
        { status: 403, headers: NO_STORE }
      );
    }
    if (err instanceof Error && err.name === "IdentityUnavailableError") {
      return Response.json({ error: "identity_unavailable" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
    }
    return Response.json({ error: "account_delete_failed" }, { status: 502, headers: NO_STORE });
  }
  if (!deleted) {
    // Gone between the lookup and the write: nothing was changed by this request.
    return Response.json({ error: "user_not_found" }, { status: 404, headers: NO_STORE });
  }

  // Audit: Go also records identity.user.updated with this actor inside the same write. A BFF audit call here would
  // be refused (the deactivation just voided this session's sat), so none is attempted.

  let revoked = true;
  await revokeJti(session.jti, Math.max(session.exp - Math.floor(Date.now() / 1000), 60)).catch(() => { revoked = false; });
  const rt = jar.get(refreshCookieName())?.value;
  if (rt && (await verifyRefreshToken(rt))) {
    await deleteRefreshToken(rt).catch(() => { revoked = false; });
  }

  const headers = new Headers(NO_STORE);
  for (const v of clearedAuthCookieValues()) headers.append("Set-Cookie", v);
  return new Response(JSON.stringify({ ok: true, revoked, message: "Account deleted." }), { status: 200, headers });
}

// GET /api/auth/account — returns current user's public profile
export async function GET(): Promise<Response> {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) {
    return Response.json({ error: "unauthenticated" }, { status: 401 });
  }
  let user;
  try {
    user = await findByEmail(session.email);
  } catch {
    return Response.json({ error: "identity_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
  }
  if (!user || user.tenantId !== session.tenantId) {
    return Response.json({ error: "user_not_found" }, { status: 404 });
  }
  return Response.json({ user: sanitize(user) });
}
