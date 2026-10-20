import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { findById, adminResetMfa } from "@/lib/users";
import { isIdentityUnavailable } from "@/lib/users-go";
import { recordServerAuditEvent } from "@/lib/server-audit";
import { resetUserMfa } from "@/lib/admin-mfa-reset";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/admin-reset-mfa  { userId, confirm }
 * ADMIN-only (edge: ADMIN_API in lib/api-authz.ts; here again, fail closed). Policy and
 * every refusal live in lib/admin-mfa-reset.ts. CSRF Origin rules are enforced by
 * middleware.ts for every state-changing /api request.
 */
export async function POST(req: Request): Promise<Response> {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    if (session && session.role === "ADMIN") return Response.json({ error: "invalid_body" }, { status: 400 });
  }

  const r = await resetUserMfa(session, body, {
    findById,
    disableMfa: (target, actor) => adminResetMfa(target.id, actor),
    isUnavailable: (e) => isIdentityUnavailable(e) || (e instanceof Error && e.name === "UserStoreUnavailableError"),
    audit: (s, type, meta) => recordServerAuditEvent({ email: s.email, tenantId: s.tenantId, role: String(s.role) }, type, meta),
  });
  return Response.json(r.body, { status: r.status });
}
