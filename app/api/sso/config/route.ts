/**
 * GET/PUT/PATCH/DELETE /api/sso/config: the organisation's single sign-on settings, for its own administrator. The Go API
 * takes the organisation from the token and also requires two-step verification.
 */
import { callUpstream, defaultUpstreamDeps, type UpstreamCall } from "@/lib/bff-upstream";
import { PLATFORM_TENANT } from "@/lib/tenant-assign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 64 * 1024;

async function proxy(call: Pick<UpstreamCall, "method" | "body" | "contentType">): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (session && session.role !== "ADMIN") return Response.json({ error: "organisation_admin_only" }, { status: 403 });
  if (session && session.tenantId === PLATFORM_TENANT) return Response.json({ error: "sso_not_available_for_platform" }, { status: 403 });
  // Members type the organisation's own name at sign-in: it is the session's, so it is added here.
  const transform: UpstreamCall["transform"] = (body, s) => ({ ...(body as Record<string, unknown>), organisation: s.tenantId });
  return callUpstream({ ...call, path: "/api/sso/config", transform }, { ...defaultUpstreamDeps, getSession: async () => session });
}

export const GET = () => proxy({ method: "GET" });

async function send(method: "PUT" | "PATCH", req: Request): Promise<Response> {
  const body = await req.text();
  if (body.length > MAX_BODY_BYTES) return Response.json({ error: "payload_too_large" }, { status: 413 });
  return proxy({ method, body, contentType: "application/json" });
}

export const PUT = (req: Request) => send("PUT", req);

/** {"sso_only": boolean}: whether members may still use passwords. */
export const PATCH = (req: Request) => send("PATCH", req);

export const DELETE = () => proxy({ method: "DELETE" });
