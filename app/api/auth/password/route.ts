import { cookies } from "next/headers";
import { verifySession, sessionCookieName, refreshCookieName } from "@/lib/auth";
import { auditOwnCredentialEvent } from "@/lib/server-audit";
import { revokeJti, deleteRefreshToken } from "@/lib/token-store";
import { clearedAuthCookieHeaders } from "@/lib/session-clear";
import { changePassword, verifyPassword } from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/auth/password — change password for the currently logged-in user.
export async function POST(req: Request): Promise<Response> {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });

  let body: { current?: string; next?: string };
  try { body = await req.json(); }
  catch { return Response.json({ error: "invalid_body" }, { status: 400 }); }

  const currentPw = body.current ?? "";
  const nextPw    = body.next    ?? "";

  if (!currentPw) return Response.json({ error: "current_password_required" }, { status: 400 });
  if (nextPw.length < 8) return Response.json(
    { error: "password_too_short", message: "New password must be at least 8 characters." },
    { status: 400 }
  );

  // Go-owned identity records identity.password.change in the same transaction as the change. The legacy store has no
  // record of its own: check the current password, save the record, then change it (503 and no change if not saved).
  if (process.env.IDENTITY_SOURCE !== "postgres") {
    if (!(await verifyPassword(session.email, currentPw))) {
      return Response.json({ error: "wrong_password", message: "Current password is incorrect." }, { status: 401 });
    }
    const refused = await auditOwnCredentialEvent(session, "auth.password_changed", { reason: "user_change" });
    if (refused) return refused;
  }
  const result = await changePassword(session.email, currentPw, nextPw);

  if (result === "wrong_password") {
    return Response.json({ error: "wrong_password", message: "Current password is incorrect." }, { status: 401 });
  }
  if (result === "sso_required") {
    return Response.json({ error: "sso_required", message: "Your organisation signs in with single sign-on only, so there is no password to change." }, { status: 409 });
  }
  if (result === "not_found") {
    return Response.json({ error: "user_not_found" }, { status: 404 });
  }

  // With Go-owned identity a password change voids every earlier session of the account, this one
  // included (Go reads the cut-off from Postgres). End it here so the browser signs in again.
  if (process.env.IDENTITY_SOURCE === "postgres") {
    const rt = jar.get(refreshCookieName())?.value;
    if (rt) await deleteRefreshToken(rt).catch(() => {});
    await revokeJti(session.jti, Math.max(session.exp - Math.floor(Date.now() / 1000), 60)).catch(() => {});
    return new Response(JSON.stringify({ ok: true, reauth: true }), { status: 200, headers: clearedAuthCookieHeaders() });
  }
  return Response.json({ ok: true });
}
