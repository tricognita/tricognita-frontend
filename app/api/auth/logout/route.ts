import { cookies } from "next/headers";
import {
  sessionCookieName,
  refreshCookieName,
  verifySession,
  verifyRefreshToken,
} from "@/lib/auth";
import { revokeJti, revokeSessionLineage, deleteRefreshToken, recordSecurityEvent } from "@/lib/token-store";
import { clientIpFromHeaders } from "@/lib/rate-limit";
import { recordServerAuditEvent } from "@/lib/server-audit";
import { clearedAuthCookieValues } from "@/lib/session-clear";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const jar = await cookies();
  const accessToken  = jar.get(sessionCookieName())?.value;
  const refreshToken = jar.get(refreshCookieName())?.value;
  const ip = clientIpFromHeaders(req);
  const ua = req.headers.get("user-agent") ?? "";
  // False when the shared store could not be written (access-token revocation or refresh-token deletion): the
  // cookie is still cleared and the access token is revoked on this instance, but another instance may accept it,
  // or the refresh token may still rotate, until it expires.
  let revokedEverywhere = true;

  // Revoke the access token JTI immediately — stolen cookies stop working now
  if (accessToken) {
    // Skip the revocation check (we are revoking it) and accept a cookie issued before sat existed: sign-out
    // must be able to revoke every signature-valid, unexpired session.
    const session = await verifySession(accessToken, "", false, false);
    if (session) {
      await recordServerAuditEvent({ email: session.email, tenantId: session.tenantId, role: session.role }, "auth.logout", { ip });
    }
    if (session?.jti) {
      const remainingTtl = session.exp - Math.floor(Date.now() / 1000);
      // The token is already on this instance's revocation list; this is the shared store.
      await revokeJti(session.jti, Math.max(remainingTtl, 60)).catch(() => {
        revokedEverywhere = false;
      });
      if (session.sat !== undefined) {
        await revokeSessionLineage(session.tenantId, session.email, session.sat).catch(() => {
          revokedEverywhere = false;
        });
      }
      recordSecurityEvent({
        type: "token_revoked",
        email: session.email,
        ip, ua,
        ts: new Date().toISOString(),
        data: { jti: session.jti, reason: "logout" },
      }).catch(() => {});
    }
  }

  // Revoke the refresh token — prevent it being used after logout
  if (refreshToken) {
    const rp = await verifyRefreshToken(refreshToken);
    if (rp) {
      // If the shared store cannot be written the refresh token stays redeemable (up to its expiry), so say so.
      await deleteRefreshToken(refreshToken).catch(() => {
        revokedEverywhere = false;
      });
      recordSecurityEvent({
        type: "logout",
        email: rp.email,
        ip, ua,
        ts: new Date().toISOString(),
        data: { refresh_jti: rp.jti },
      }).catch(() => {});
    }
  }

  // Contract §4: 200 only when both the session jti revocation (which Go reads) and the refresh-token deletion
  // reached the shared store. Otherwise 503 {revoked:false} and the cookies are KEPT: the user is told sign-out
  // failed and can retry, and the retry can still revoke the jti and delete the refresh token. Clearing them here
  // would make the retry a no-op that reports success while a captured cookie or JIT token still works elsewhere.
  if (!revokedEverywhere) {
    return new Response(JSON.stringify({ ok: false, revoked: false, error: "revocation_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", "Retry-After": "5", "Cache-Control": "no-store" },
    });
  }
  // One Set-Cookie header per cookie: a comma-joined value is parsed as a single cookie, so the
  // second (the refresh cookie) was never cleared.
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const v of clearedAuthCookieValues()) headers.append("Set-Cookie", v);
  return new Response(JSON.stringify({ ok: true, revoked: true }), { status: 200, headers });
}
