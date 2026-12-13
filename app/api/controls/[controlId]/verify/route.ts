import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";
import { logRoute, withRequestContext } from "@/lib/bff-log";
import { upstreamSegment } from "@/lib/upstream-path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// BFF proxy → on-demand control verification ("Verify now").
//
// The browser never reaches the Go API directly. The tenant is taken from the
// verified session cookie and carried in a freshly minted JIT token; the
// specific resource is named only by the opaque id the product already
// showed this session on this same control (see safeResourceRef on the Go
// side) — the BFF is a pass-through for that id, never a place that resolves
// or trusts a raw identifier itself.
//
// Timeout: Go's own assessment path can legitimately run close to its
// internal 2-minute ceiling against a live cloud account. Reusing the ~15s
// budget read routes use would just recreate the exact BFF-timeout-vs-slow-
// backend failure already known from /api/evidence, for a call that is slow
// by design rather than by accident.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ controlId: string }> },
): Promise<Response> {
  const { controlId } = await params;
  return withRequestContext(req, async (ctx) => {
    const jar = await cookies();
    const session = await verifySession(jar.get(sessionCookieName())?.value);
    if (!session) {
      logRoute(ctx, "warn", "unauthenticated");
      return ctx.errorJson({ error: "authentication_required" }, 401);
    }

    const seg = upstreamSegment(controlId);
    if (seg === null) {
      logRoute(ctx, "warn", "invalid_path_parameter");
      return ctx.errorJson({ error: "invalid_path_parameter" }, 400);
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
      const upstream = await fetch(
        `${GO_API}/api/controls/${seg}/verify${qs ? "?" + qs : ""}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "X-Initiated-By": session.email,
            "X-Request-ID": ctx.requestId,
          },
          signal: AbortSignal.timeout(130_000),
        },
      );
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
