/**
 * GET /api/auth/sso/callback: where the identity provider sends the browser back. Every answer is a redirect to a
 * fixed path on this site, and clears the binding cookie. The query (code, state) is never logged or passed on.
 */
import { identityFrom, ssoPost } from "@/lib/identity-client";
import { establishSession } from "@/lib/sign-in";
import { resolveClientIp } from "@/lib/client-ip";
import { BINDING_COOKIE, MFA_COOKIE, bindingHash, readCookie, ssoCookie, ssoEnabled, ssoLimited } from "@/lib/sso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const rid = req.headers.get("x-request-id") ?? crypto.randomUUID();

  const redirect = (location: string, cookies: string[] = []) => {
    const h = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Request-ID": rid });
    for (const c of [...cookies, ssoCookie(BINDING_COOKIE, "", 0)]) h.append("Set-Cookie", c);
    return new Response(null, { status: 303, headers: h });
  };
  const fail = (code: "failed" | "cancelled" | "expired" | "unavailable" | "rate_limited") => redirect(`/login?sso=${code}`);

  try {
    if ((await ssoLimited(req, "callback")) !== null) return fail("rate_limited");
    if (!ssoEnabled()) return fail("failed");
    const binding = readCookie(req, BINDING_COOKIE);
    if (!binding) return fail("expired");

    const q = new URL(req.url).searchParams;
    if (q.has("error")) return fail("cancelled");
    const code = q.get("code") ?? "";
    const state = q.get("state") ?? "";
    const iss = q.get("iss") ?? "";
    if (!code || !state || code.length > 8192 || state.length > 512 || iss.length > 512) return fail("failed");

    const { status, data } = await ssoPost("complete", { state, code, binding: bindingHash(binding), ...(iss ? { iss } : {}) });
    if (status === 401) return fail("failed");
    if (status !== 200) {
      console.error(`[auth/sso/callback] rid=${rid} upstream ${status}`);
      return fail("unavailable");
    }
    if (data.mfa_required === true && typeof data.continuation === "string" && /^[A-Za-z0-9_-]+$/.test(data.continuation)) {
      return redirect("/login?sso=mfa", [ssoCookie(MFA_COOKIE, `${data.continuation}.${binding}`, 300)]);
    }

    const identity = identityFrom(data);
    if (!identity.email || !identity.role) return fail("unavailable");
    const session = await establishSession(req, rid, identity, {
      mfaVerified: identity.mfaVerified,
      mfaEnrolRequired: identity.mfaEnrolRequired,
      sessionsValidAfter: identity.sessionsValidAfter,
      ip: resolveClientIp(req.headers).ip,
    });
    if (!session.ok) return fail("unavailable");
    // Forced password change and enrolment are applied by middleware from the session's own flags.
    return redirect("/dashboard", session.headers.getSetCookie());
  } catch {
    console.error(`[auth/sso/callback] rid=${rid} sign-in could not be completed`);
    return fail("unavailable");
  }
}
