import { verifySession, sessionCookieName, refreshCookieName } from "@/lib/auth";
import { enableMFA, disableMFA, findByEmail } from "@/lib/users";
import { mfaBegin, mfaConfirm, mfaDisable, isIdentityUnavailable, isMfaKeyUnavailable } from "@/lib/users-go";
import { generateMFASecret, verifyMFAToken } from "@/lib/mfa";
import { cookies } from "next/headers";
import { revokeJti, deleteRefreshToken } from "@/lib/token-store";
import { clearedAuthCookieHeaders } from "@/lib/session-clear";
import { withMfaCodeLimit } from "@/lib/mfa-attempts";
import { recordServerAuditEvent, requireServerAuditEvent } from "@/lib/server-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName())?.value;
  const session = await verifySession(token);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });

  // Postgres identity: Go generates the secret, seals it, and keeps it pending
  // until a valid code is confirmed. Starting again replaces the pending secret.
  if (process.env.IDENTITY_SOURCE === "postgres") {
    try {
      return Response.json(await mfaBegin(session.email));
    } catch (err) {
      return mfaErrorResponse(err);
    }
  }

  const user = await findByEmail(session.email);
  if (!user) return Response.json({ error: "user_not_found" }, { status: 404 });

  // Generate a new secret
  const mfa = generateMFASecret(user.email);
  
  return Response.json({
    secret: mfa.secret,
    uri: mfa.uri,
  });
}

export async function POST(req: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName())?.value;
  const session = await verifySession(token);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });

  let body: { action: "enable" | "disable"; secret?: string; code?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }

  if (process.env.IDENTITY_SOURCE === "postgres") {
    // The secret never travels back through the browser: only a code does.
    if ((body.action !== "enable" && body.action !== "disable") || typeof body.code !== "string" || !body.code) {
      return Response.json({ error: "missing_fields" }, { status: 400 });
    }
    try {
      const action = body.action;
      const code = body.code;
      // Same brute-force limit as the sign-in code check (lib/mfa-attempts.ts); a locked attempt never reaches Go.
      const attempt = await withMfaCodeLimit(session.email, () =>
        action === "enable" ? mfaConfirm(session.email, code) : mfaDisable(session.email, code));
      if (attempt.limited) {
        return Response.json(
          { error: "rate_limited", retryAfterSeconds: attempt.retryAfterSeconds },
          { status: 429, headers: { "Retry-After": String(attempt.retryAfterSeconds) } },
        );
      }
      const r = attempt.result;
      if (r !== "ok") return Response.json({ error: "invalid_code" }, { status: 400 });
      // An enrolment-only session (after an MFA reset) was minted without a second factor, so it can
      // never carry the `mfa` claim the Go API now requires. End it: the user signs in again with a code.
      if (body.action === "enable" && session.mfaEnrol) {
        const rt = cookieStore.get(refreshCookieName())?.value;
        if (rt) await deleteRefreshToken(rt).catch(() => {});
        await revokeJti(session.jti, Math.max(session.exp - Math.floor(Date.now() / 1000), 60)).catch(() => {});
        return new Response(JSON.stringify({ ok: true, reauth: true }), { status: 200, headers: clearedAuthCookieHeaders() });
      }
      return Response.json({ ok: true });
    } catch (err) {
      return mfaErrorResponse(err);
    }
  }

  if (body.action === "disable") {
    // Privileged (weakens security posture): audit record saved BEFORE the change, else 503 and nothing changes.
    const refused = await requireServerAuditEvent(session, "auth.mfa_disabled");
    if (refused) return refused;
    await disableMFA(session.email);
    return Response.json({ ok: true });
  }

  if (body.action === "enable") {
    if (!body.secret || !body.code) {
      return Response.json({ error: "missing_fields" }, { status: 400 });
    }

    const isValid = verifyMFAToken(body.secret, body.code);
    if (!isValid) {
      return Response.json({ error: "invalid_code" }, { status: 400 });
    }

    // Enabling MFA reduces risk: recorded best-effort, never blocked by an audit outage.
    await recordServerAuditEvent(session, "auth.mfa_enabled");
    await enableMFA(session.email, body.secret);
    return Response.json({ ok: true });
  }

  return Response.json({ error: "invalid_action" }, { status: 400 });
}

/** 503 when identity or MFA is unavailable (fail closed); otherwise the Go error code. */
function mfaErrorResponse(err: unknown): Response {
  // The MFA encryption key is not configured on the API: a configuration fault, not an identity outage.
  if (isMfaKeyUnavailable(err)) {
    return Response.json({ error: "mfa_unavailable" }, { status: 503 });
  }
  if (isIdentityUnavailable(err)) {
    return Response.json({ error: "identity_unavailable" }, { status: 503 });
  }
  const code = err instanceof Error ? err.message : "mfa_error";
  const status = code === "mfa_unavailable" ? 503 : code === "user_not_found" ? 404 : 409;
  return Response.json({ error: code }, { status });
}
