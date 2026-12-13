import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";
import { logRoute, withRequestContext } from "@/lib/bff-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// BFF proxy → this tenant's control-verification evidence.
//
// The browser never reaches the Go API directly. The tenant is taken from the
// verified session cookie and carried in a freshly minted JIT token, so a
// caller cannot name a tenant and the backend resolves it server-side.
//
// Upstream is /api/evidence, the product's evidence surface — not
// /api/assurance/evidence, which returns the raw signed chain (hashes,
// signatures, database ids). Those stay behind the audit-scoped assurance API
// for offline re-verification; the browser is given the product record.
export async function GET(req: Request): Promise<Response> {
  return withRequestContext(req, async (ctx) => {
    const jar = await cookies();
    const session = await verifySession(jar.get(sessionCookieName())?.value);
    if (!session) {
      logRoute(ctx, "warn", "unauthenticated");
      return ctx.errorJson({ error: "authentication_required" }, 401);
    }

    const check = secretOrError();
    if (check instanceof Response) {
      logRoute(ctx, "error", "jit_not_configured");
      return ctx.respond(check);
    }
    let token: string;
    try {
      token = await getJitToken({
      sub: session.email,
      tenantId: session.tenantId,
      role: session.role,
      sat: session.sat, jti: session.jti,
      mfa: session.mfa === true,
    });
    } catch (e) {
      // Same mapping as lib/bff-upstream.ts: the session could not be vouched for (503, retryable), never a 500.
      if (isJitSessionUnavailable(e)) return Response.json({ error: "session_check_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
      throw e;
    }

    const qs = new URL(req.url).searchParams.toString();
    try {
      const upstream = await fetch(`${GO_API}/api/evidence${qs ? "?" + qs : ""}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Initiated-By": session.email,
          "X-Request-ID": ctx.requestId,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!upstream.ok) {
        logRoute(ctx, "warn", "upstream.non_ok", {
          tenant_id: session.tenantId,
          upstream_status: upstream.status,
        });
        return ctx.respond(upstream);
      }
      return ctx.respond(Response.json(await upstream.json()));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      logRoute(ctx, "error", "upstream.unreachable", {
        tenant_id: session.tenantId,
        detail,
      });
      // Never a fixture fallback: an unreachable backend is an unavailable
      // surface, not an empty one.
      return ctx.errorJson({ error: "backend_unreachable", detail }, 502);
    }
  });
}
