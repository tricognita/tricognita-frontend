import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";
import { logRoute, withRequestContext } from "@/lib/bff-log";
import { upstreamSegment } from "@/lib/upstream-path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// BFF proxy → Go evidence verification (GET /api/assurance/verify/:id).
// Recomputes the per-tenant signature + content hash for one evidence record.
export async function GET(
  req: Request,
  routeCtx: { params: Promise<{ id: string }> },
): Promise<Response> {
  return withRequestContext(req, async (ctx) => {
    const { id } = await routeCtx.params;
    const jar = await cookies();
    const session = await verifySession(jar.get(sessionCookieName())?.value);
    if (!session) {
      logRoute(ctx, "warn", "unauthenticated");
      return ctx.errorJson({ error: "authentication_required" }, 401);
    }

    const seg = upstreamSegment(id);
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

    try {
      const upstream = await fetch(
        `${GO_API}/api/assurance/verify/${seg}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "X-Initiated-By": session.email,
            "X-Request-ID": ctx.requestId,
          },
          signal: AbortSignal.timeout(10000),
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
      return ctx.errorJson({ error: "backend_unreachable", detail }, 502);
    }
  });
}
