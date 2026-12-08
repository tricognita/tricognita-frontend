import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";
import { logRoute, withRequestContext } from "@/lib/bff-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// BFF proxy → Go Detection Assurance Control Posture report (G3 P2).
export async function GET(req: Request): Promise<Response> {
  return withRequestContext(req, async (ctx) => {
    const jar = await cookies();
    const sessionToken = jar.get(sessionCookieName())?.value;
    const session = await verifySession(sessionToken);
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

    const url = new URL(req.url);
    const qs = url.searchParams.toString();
    try {
      const upstream = await fetch(
        `${GO_API}/api/assurance/reports/control-posture${qs ? "?" + qs : ""}`,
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
      return ctx.errorJson(
        {
          error: "backend_unreachable",
          message:
            "No data available. Connect a cloud environment to begin scanning.",
          detail,
        },
        502,
      );
    }
  });
}
