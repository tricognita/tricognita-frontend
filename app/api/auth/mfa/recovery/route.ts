import { cookies } from "next/headers";
import { verifySession, sessionCookieName, refreshCookieName } from "@/lib/auth";
import { mfaRecoveryGenerate, mfaRecoveryStatus, isIdentityUnavailable, isMfaKeyUnavailable } from "@/lib/users-go";
import { withMfaCodeLimit } from "@/lib/mfa-attempts";
import { deleteRefreshToken, revokeJti } from "@/lib/token-store";
import { clearedAuthCookieHeaders } from "@/lib/session-clear";
import { requestIdFromHeaders, REQUEST_ID_HEADER } from "@/lib/request-id";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How many unused recovery codes the signed-in user has left (a count, never the codes). */
export async function GET() {
  const token = (await cookies()).get(sessionCookieName())?.value;
  const session = await verifySession(token);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (process.env.IDENTITY_SOURCE !== "postgres") return Response.json({ error: "recovery_codes_unavailable" }, { status: 501 });
  try {
    return Response.json({ remaining: await mfaRecoveryStatus(session.email) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return fail(err);
  }
}

/**
 * Generate a new set. Body: { code } = a current authenticator code. The ten codes are returned ONCE in this response and
 * the user's other sessions are voided by the API, so this session is ended too and the user signs in again.
 */
export async function POST(req: Request) {
  const cookieStore = await cookies();
  const session = await verifySession(cookieStore.get(sessionCookieName())?.value);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (process.env.IDENTITY_SOURCE !== "postgres") return Response.json({ error: "recovery_codes_unavailable" }, { status: 501 });

  let code = "";
  try {
    const b = (await req.json()) as { code?: unknown };
    code = typeof b.code === "string" ? b.code : "";
  } catch {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }
  if (!code) return Response.json({ error: "missing_fields" }, { status: 400 });

  try {
    let codes: string[] = [];
    // Same brute-force limit as every other authenticator-code check.
    const attempt = await withMfaCodeLimit(session.email, async () => {
      const r = await mfaRecoveryGenerate(session.email, code);
      if (r === "invalid_code") return "invalid_code" as const;
      codes = r.codes;
      return "ok" as const;
    });
    if (attempt.limited) {
      return Response.json({ error: "rate_limited", retryAfterSeconds: attempt.retryAfterSeconds }, { status: 429, headers: { "Retry-After": String(attempt.retryAfterSeconds) } });
    }
    if (attempt.result !== "ok") return Response.json({ error: "invalid_code" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    // The API voided every earlier session; end this one explicitly so the cookie is not left half-valid.
    const rt = cookieStore.get(refreshCookieName())?.value;
    if (rt) await deleteRefreshToken(rt).catch(() => {});
    await revokeJti(session.jti, Math.max(session.exp - Math.floor(Date.now() / 1000), 60)).catch(() => {});
    const headers = new Headers(clearedAuthCookieHeaders() as HeadersInit);
    headers.set("Content-Type", "application/json");
    headers.set("Cache-Control", "no-store");
    return new Response(JSON.stringify({ ok: true, reauth: true, codes }), { status: 200, headers });
  } catch (err) {
    return fail(err);
  }
}

function fail(err: unknown): Response {
  const requestId = requestIdFromHeaders(new Headers());
  const h = { [REQUEST_ID_HEADER]: requestId };
  if (isMfaKeyUnavailable(err)) return Response.json({ error: "mfa_unavailable", requestId }, { status: 503, headers: h });
  if (isIdentityUnavailable(err)) return Response.json({ error: "identity_unavailable", requestId }, { status: 503, headers: h });
  const raw = err instanceof Error ? err.message : "";
  // Only a short snake_case API error code is safe to log or branch on. Anything else (a driver, network or runtime message)
  // may carry hostnames, addresses or fragments of a query, so it is reduced to a fixed label before it reaches the log.
  const code = /^[a-z][a-z0-9_]{1,40}$/.test(raw) ? raw : "unexpected_error";
  const failure = { ts: new Date().toISOString(), level: "error", msg: "mfa_recovery_failed", request_id: requestId, error: code };
  console.error(JSON.stringify(failure));
  return Response.json({ error: code === "mfa_not_enabled" ? code : "mfa_error", requestId }, { status: code === "mfa_not_enabled" ? 409 : 502, headers: h });
}
