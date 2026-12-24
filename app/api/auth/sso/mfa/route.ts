/**
 * POST /api/auth/sso/mfa {mfaCode}: the second factor after single sign-on. The continuation is in an HttpOnly cookie
 * and is good for one try, so any answer from the identity service ends it: a refusal means starting again.
 */
import { identityFrom, ssoPost } from "@/lib/identity-client";
import { establishSession } from "@/lib/sign-in";
import { resolveClientIp } from "@/lib/client-ip";
import { MFA_COOKIE, bindingHash, readCookie, ssoCookie, ssoEnabled, ssoLimited } from "@/lib/sso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2 * 1024;

export async function POST(req: Request): Promise<Response> {
  const rid = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const headers = (extra: Record<string, string> = {}) => new Headers({ "Cache-Control": "no-store", "X-Request-ID": rid, ...extra });
  const end = (status: number, error: string) =>
    Response.json({ error }, { status, headers: headers({ "Set-Cookie": ssoCookie(MFA_COOKIE, "", 0) }) });

  const retryAfter = await ssoLimited(req, "mfa");
  if (retryAfter !== null) return Response.json({ error: "rate_limited" }, { status: 429, headers: headers({ "Retry-After": String(retryAfter) }) });

  let mfaCode: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return Response.json({ error: "payload_too_large" }, { status: 413, headers: headers() });
    mfaCode = (JSON.parse(text) as { mfaCode?: unknown }).mfaCode;
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400, headers: headers() });
  }
  const [continuation, binding] = readCookie(req, MFA_COOKIE).split(".");
  if (!continuation || !binding) return end(401, "sso_expired");
  if (!ssoEnabled()) return end(401, "sso_failed");
  if (typeof mfaCode !== "string" || !/^\d{6}$/.test(mfaCode)) return Response.json({ error: "invalid_mfa_format" }, { status: 400, headers: headers() });

  try {
    const { status, data } = await ssoPost("mfa", { continuation, binding: bindingHash(binding), mfa_code: mfaCode });
    if (status === 401) return end(401, data.error === "invalid_mfa_code" ? "sso_invalid_mfa_code" : "sso_failed");
    const identity = identityFrom(data);
    if (status !== 200 || !identity.email || !identity.role) {
      console.error(`[auth/sso/mfa] rid=${rid} upstream ${status}`);
      return end(503, "sso_unavailable");
    }
    const session = await establishSession(req, rid, identity, {
      mfaVerified: identity.mfaVerified,
      mfaEnrolRequired: identity.mfaEnrolRequired,
      sessionsValidAfter: identity.sessionsValidAfter,
      ip: resolveClientIp(req.headers).ip,
    });
    session.headers.append("Set-Cookie", ssoCookie(MFA_COOKIE, "", 0));
    return session;
  } catch {
    console.error(`[auth/sso/mfa] rid=${rid} sign-in could not be completed`);
    return end(503, "sso_unavailable");
  }
}
