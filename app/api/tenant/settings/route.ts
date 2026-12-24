import { GO_API } from "@/lib/jit-secret";
import { authedRoute, logRoute } from "@/lib/bff-log";
import { mfaMandateRefusal } from "@/lib/mfa-mandate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET/POST/PATCH /api/tenant/settings
 *
 * Tenant-scoped BFF route for the signed-in organisation's own settings
 * (specifically `require_mfa`). Unlike /api/organizations (platform operator only),
 * this route is open to any tenant's ADMIN and derives tenantId strictly from
 * the verified server session cookie.
 *
 * Go upstream (`handleTenantSettings`) serves GET and POST on
 * `/api/tenants/{id}/settings` and requires org ADMIN + active MFA on POST.
 */
export const GET = authedRoute(async ({ ctx, session, token }) => {
  if (session.role !== "ADMIN") {
    logRoute(ctx, "warn", "tenant_settings.forbidden", { actor_role: session.role });
    return ctx.errorJson({ error: "forbidden" }, 403);
  }
  if (!session.tenantId) {
    logRoute(ctx, "warn", "tenant_settings.missing_tenant");
    return ctx.errorJson({ error: "forbidden", message: "Tenant context missing." }, 403);
  }
  try {
    const upstream = await fetch(
      `${GO_API}/api/tenants/${encodeURIComponent(session.tenantId)}/settings`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Initiated-By": session.email,
          "X-Request-ID": ctx.requestId,
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!upstream.ok) {
      logRoute(ctx, "warn", "tenant_settings.get_upstream_non_ok", {
        tenant_id: session.tenantId,
        upstream_status: upstream.status,
      });
      if (upstream.status >= 500) {
        return ctx.errorJson(
          { error: "backend_error", message: "Organisation settings service failed." },
          upstream.status,
        );
      }
    }
    return upstream;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logRoute(ctx, "error", "tenant_settings.get_upstream_unreachable", {
      tenant_id: session.tenantId,
      detail,
    });
    return ctx.errorJson(
      { error: "backend_unreachable", message: "Organisation settings service is offline.", detail },
      502,
    );
  }
});

async function updateTenantSettings(args: {
  ctx: Parameters<Parameters<typeof authedRoute>[0]>[0]["ctx"];
  session: Parameters<Parameters<typeof authedRoute>[0]>[0]["session"];
  token: string;
  req: Request;
}): Promise<Response> {
  const { ctx, session, token, req } = args;
  if (!session.tenantId) {
    logRoute(ctx, "warn", "tenant_settings.missing_tenant");
    return ctx.errorJson({ error: "forbidden", message: "Tenant context missing." }, 403);
  }
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return ctx.errorJson({ error: "invalid_json", message: "Request body must be a JSON object." }, 400);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return ctx.errorJson({ error: "require_mfa_boolean_required", message: "require_mfa boolean required" }, 400);
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.require_mfa !== "boolean") {
    return ctx.errorJson({ error: "require_mfa_boolean_required", message: "require_mfa boolean required" }, 400);
  }
  const refusal = mfaMandateRefusal(body.require_mfa);
  if (refusal) return ctx.errorJson(refusal, 409);
  try {
    const upstream = await fetch(
      `${GO_API}/api/tenants/${encodeURIComponent(session.tenantId)}/settings`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Initiated-By": session.email,
          "X-Request-ID": ctx.requestId,
        },
        body: JSON.stringify({ require_mfa: body.require_mfa }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!upstream.ok) {
      logRoute(ctx, "warn", "tenant_settings.update_upstream_non_ok", {
        tenant_id: session.tenantId,
        upstream_status: upstream.status,
      });
      if (upstream.status >= 500) {
        return ctx.errorJson(
          { error: "backend_error", message: "Organisation settings service failed." },
          upstream.status,
        );
      }
    }
    return upstream;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logRoute(ctx, "error", "tenant_settings.update_upstream_unreachable", {
      tenant_id: session.tenantId,
      detail,
    });
    return ctx.errorJson(
      { error: "backend_unreachable", message: "Organisation settings service is offline.", detail },
      502,
    );
  }
}

export const POST = authedRoute(async ({ ctx, session, token, req }) => {
  if (session.role !== "ADMIN") {
    logRoute(ctx, "warn", "tenant_settings.forbidden", { actor_role: session.role });
    return ctx.errorJson({ error: "forbidden" }, 403);
  }
  return updateTenantSettings({ ctx, session, token, req });
});

export const PATCH = authedRoute(async ({ ctx, session, token, req }) => {
  if (session.role !== "ADMIN") {
    logRoute(ctx, "warn", "tenant_settings.forbidden", { actor_role: session.role });
    return ctx.errorJson({ error: "forbidden" }, 403);
  }
  return updateTenantSettings({ ctx, session, token, req });
});
